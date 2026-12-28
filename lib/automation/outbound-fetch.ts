/**
 * A chamada de saída que conecta exatamente no endereço que a guarda conferiu.
 *
 * A guarda (`assertDestinoResolvidoSeguro`) resolve o nome e julga cada
 * endereço. Este `fetch` recebe ESSES endereços e os entrega ao socket
 * (`lookupFixo`): a conexão não consulta o nome de novo, então o endereço
 * usado é o que foi julgado. Sem endereço conferido para um nome, a conexão é
 * recusada — só IP literal dispensa a lista, porque não há o que resolver.
 *
 * Não segue redirecionamento: o 3xx volta como resposta, e quem chama decide
 * (e confere o destino novo pela mesma guarda).
 *
 * Resposta comprimida (`content-encoding` gzip, deflate ou br) é aberta em
 * FLUXO: nada é acumulado aqui, então o teto de tamanho de quem lê conta os
 * bytes já abertos e corta a leitura no ponto em que estoura. Codificações
 * empilhadas (`gzip, br`) abrem da última para a primeira. Codificação
 * desconhecida é erro, nunca corpo cru entregue como se fosse o conteúdo.
 */
import type { LookupAddress } from "node:dns";
import * as http from "node:http";
import * as https from "node:https";
import { isIP } from "node:net";
import { pipeline, Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

import { lookupFixo } from "@/lib/automation/outbound-ip";

/** Sem um byte durante este tempo, a chamada cai: o mesmo limite do `fetch` do Node. */
const INATIVIDADE_MS = 300_000;

/** Ligar (TCP e TLS) tem prazo próprio, também o do `fetch` do Node. */
const LIGACAO_MS = 10_000;

/** Status que o `Response` só aceita sem corpo. */
const SEM_CORPO = new Set([204, 205, 304]);

const ABRIR: Record<string, (() => NodeJS.ReadWriteStream) | undefined> = {
  gzip: createGunzip,
  "x-gzip": createGunzip,
  deflate: createInflate,
  br: createBrotliDecompress,
};

export class CodificacaoNaoSuportadaError extends Error {
  constructor(codificacao: string) {
    super(`codificação de resposta não suportada: ${codificacao.slice(0, 40)}`);
  }
}

/** Camadas de compressão aceites numa resposta; mais do que isto só serve para gastar processador. */
const MAX_CODIFICACOES = 5;

function corpoDoPedido(corpo: RequestInit["body"]): string | Uint8Array | undefined {
  if (corpo === undefined || corpo === null) return undefined;
  if (typeof corpo === "string" || corpo instanceof Uint8Array) return corpo;
  if (corpo instanceof URLSearchParams) return corpo.toString();
  if (corpo instanceof ArrayBuffer) return new Uint8Array(corpo);
  // ponytail: string, formulário, FormData e bytes cobrem webhook, MCP, OAuth e
  // IA. Stream e Blob entram quando um chamador precisar.
  throw new Error("corpo de saída não suportado");
}

export async function fetchNoEnderecoConferido(
  input: string | URL,
  init: RequestInit,
  enderecos: LookupAddress[],
): Promise<Response> {
  const url = new URL(input);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("unsafe_url:scheme");
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const dados = new Headers(init.headers);
  // Quem passa um objeto simples tem os nomes enviados com a caixa que escreveu.
  const simples = init.headers && !(init.headers instanceof Headers) && !Array.isArray(init.headers);
  const headers: Record<string, string> = simples
    ? { ...(init.headers as Record<string, string>) }
    : Object.fromEntries(dados.entries());
  const padrao = (nome: string, valor: string) => {
    if (!dados.has(nome)) headers[nome] = valor;
  };
  // Os mesmos padrões do `fetch` global, para quem recebe não notar a troca.
  padrao("accept", "*/*");
  padrao("user-agent", "node");
  padrao("accept-encoding", "identity");
  if (init.body instanceof URLSearchParams) {
    padrao("content-type", "application/x-www-form-urlencoded;charset=UTF-8");
  }
  let corpo: string | Uint8Array | undefined;
  if (init.body instanceof FormData) {
    // O `Response` monta o multipart e devolve o `boundary` que o corpo usa.
    const montado = new Response(init.body);
    padrao("content-type", montado.headers.get("content-type")!);
    corpo = new Uint8Array(await montado.arrayBuffer());
  } else {
    corpo = corpoDoPedido(init.body);
  }
  const signal = init.signal ?? undefined;
  const transporte = url.protocol === "https:" ? https : http;

  return await new Promise<Response>((resolve, reject) => {
    const req = transporte.request(
      url,
      {
        method: init.method ?? "GET",
        headers,
        // ponytail: uma conexão por pedido. Agente com keep-alive por destino
        // conferido entra se a latência das chamadas em série pesar.
        agent: false,
        ...(signal ? { signal } : {}),
        lookup: lookupFixo(hostname, enderecos),
        ...(url.protocol === "https:" && isIP(hostname) === 0 ? { servername: hostname } : {}),
      },
      (incoming) => {
        // Todo erro ao montar a resposta é entregue a quem chamou.
        try {
          const doServidor = new Headers();
          for (const [nome, valor] of Object.entries(incoming.headers)) {
            for (const v of Array.isArray(valor) ? valor : valor === undefined ? [] : [valor]) {
              doServidor.append(nome, v);
            }
          }
          const status = incoming.statusCode ?? 502;
          const sem = SEM_CORPO.has(status) || init.method === "HEAD";
          if (sem) incoming.resume();
          let fluxo: Readable = incoming;
          const codificacoes = (incoming.headers["content-encoding"] ?? "")
            .split(",")
            .map((c) => c.trim().toLowerCase())
            .filter((c) => c !== "" && c !== "identity");
          if (!sem && codificacoes.length > 0) {
            const estranha = codificacoes.find((c) => !Object.hasOwn(ABRIR, c));
            if (estranha !== undefined || codificacoes.length > MAX_CODIFICACOES) {
              incoming.destroy();
              reject(new CodificacaoNaoSuportadaError(estranha ?? codificacoes.join(", ")));
              return;
            }
            const aberturas = codificacoes.reverse().map((c) => ABRIR[c]!());
            // `pipeline` derruba os dois lados juntos: erro de leitura chega a quem
            // lê, e quem desiste no meio (teto) encerra também a conexão.
            fluxo = pipeline([incoming, ...aberturas], () => undefined) as unknown as Readable;
            doServidor.delete("content-encoding");
            doServidor.delete("content-length");
          }
          if (signal && !sem) {
            // Cancelar durante a leitura do corpo sai com o motivo do sinal, como no `fetch`.
            const cancelar = () => fluxo.destroy(signal.reason as Error);
            signal.addEventListener("abort", cancelar, { once: true });
            fluxo.once("close", () => signal.removeEventListener("abort", cancelar));
          }
          resolve(
            new Response(sem ? null : (Readable.toWeb(fluxo) as ReadableStream), {
              status,
              statusText: incoming.statusMessage,
              headers: doServidor,
            }),
          );
        } catch (erro) {
          incoming.destroy();
          reject(erro);
        }
      },
    );
    req.setTimeout(INATIVIDADE_MS, () => req.destroy(new Error("tempo esgotado sem resposta do destino")));
    req.once("socket", (socket) => {
      const prazo = setTimeout(() => req.destroy(new Error("tempo esgotado a ligar ao destino")), LIGACAO_MS);
      const parar = () => clearTimeout(prazo);
      socket.once(url.protocol === "https:" ? "secureConnect" : "connect", parar).once("close", parar);
    });
    // Prazo estourado sai como no `fetch`: o motivo do sinal, não o erro do socket.
    req.once("error", (erro) => reject(signal?.aborted ? signal.reason : erro));
    // Toda chamada termina: conexão fechada sem resposta é falha. Depois do desfecho, não tem efeito.
    req.once("close", () => reject(signal?.aborted ? signal.reason : new Error("conexão encerrada sem resposta")));
    req.end(corpo);
  });
}
