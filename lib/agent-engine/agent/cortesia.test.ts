import { describe, expect, it } from "vitest";

import { nadaPedido, soPedeParaEsperar } from "./cortesia";

const texto = (body: string | null) => ({ type: "text", body });
const calado = (nossa: string[], ...cliente: string[]) => nadaPedido(cliente.map(texto), nossa);
const AFIRMA = "A sua encomenda segue amanhã de manhã.";

describe("what closes a conversation without an answer", () => {
  it.each([
    [[AFIRMA], "Obrigado!"],
    [[AFIRMA], "Muito obrigada pela ajuda, bom fim de semana"],
    [["Your order ships tomorrow."], "Thank you so much, have a great day!"],
    [["Tu pedido sale mañana."], "Muchas gracias, hasta luego"],
    [["Votre commande part demain."], "Merci beaucoup, bonne journée"],
    [["Siparişiniz yarın yola çıkıyor."], "Çok teşekkür ederim"],
    [["您的订单明天发货。"], "谢谢"],
    [[], "Muito obrigada!"],
    [["Posso ajudar em mais alguma coisa?"], "Não, obrigado"],
    [["Is there anything else I can help you with?"], "No"],
    [["¿Puedo ayudarte en algo más?"], "Nada más, gracias"],
    [["Obrigado e até breve!"], "Ok, obrigada"],
  ])("%j then %s", (nossa, cliente) => expect(calado(nossa, cliente)).toBe(true));
});

describe("a thank-you with nothing said before it", () => {
  it.each(["Obrigado!", "muito obrigada 🙏", "obrigado pela ajuda", "Thanks very much you", "Teşekkürler", "Çok teşekkür ederim", "sağ ol", "谢谢", "好的，谢谢你！", "非常感谢。"])(
    "%s",
    (corpo) => expect(calado([], corpo)).toBe(true),
  );
});

describe("a first contact is not a goodbye", () => {
  it.each([
    "Bom dia 😊", "Boa tarde 🙏", "Boa noite 🙂", "Good morning 👋", "Buenas tardes 😊", "Bonjour 🙏", "Salut", "Salut 😊",
    "Saludos", "Tchau", "Bom fim de semana", "👋", "😊", "Doutora 🙏",
  ])("%s", (corpo) => {
    expect(calado([], corpo)).toBe(false);
  });
  // The next day the customer opens the conversation again.
  it.each([["Bom dia 😊"], ["Good morning 👋"], ["Salut"], ["Salut 😊"], ["Saludos"], ["👋"], ["Doutora 🙏"], ["Boa tarde", "🙏"], ["Good day"], ["Buena tarde"], ["Bom domingo"]])(
    "after something we stated: %s %s",
    (...corpos) => expect(calado([AFIRMA], ...(corpos as string[]))).toBe(false),
  );
});

describe("choosing is asking", () => {
  it.each([
    // Each one picks from what we stated: a time, a length, a place, the last slot, a deadline.
    ["Temos vaga de manhã e à tarde.", "À tarde"],
    ["A estadia mínima é de uma noite e a máxima de sete.", "Uma noite"],
    ["O aluguer é ao dia e à semana.", "Um dia"],
    ["We rent the cabin by the day and by the weekend.", "A weekend"],
    ["Le gîte se loue à la nuit et à la semaine.", "Une nuit"],
    ["Alquilamos por día y por semana.", "Un día"],
    ["Entregamos em casa e na loja.", "Aqui, obrigado"],
    ["We deliver at home and at the shop.", "Here, thanks"],
    ["Só temos vaga às três da tarde.", "Sem problema"],
    ["The only slot left is at three.", "No problem 😊"],
    ["The only slot left is at three.", "No problem, thanks"],
    ["Guardamos o artigo durante uns dias.", "Até sexta"],
    ["Guardamos el artículo unos días.", "Hasta el lunes"],
    ["Temos rosas e girassóis.", "🌹"],
  ])("%s then %s", (nossa, cliente) => expect(calado([nossa], cliente)).toBe(false));
});

describe("what is still a goodbye after something we stated", () => {
  it.each([
    "😊", "🙏❤️", "Tenha um bom dia", "Um bom fim de semana", "Une belle journée", "Have a good one", "Que tenga un buen día",
    "Obrigado, bom dia 😊", "Obrigada, até sexta 🌹", "Merci, salut", "Gracias, saludos 👋", "Até logo",
  ])("%s", (corpo) => expect(calado([AFIRMA], corpo)).toBe(true));
});

describe("accepting is asking", () => {
  it.each([
    // No question mark in any of these: the invitation is in the words.
    ["Posso reservar, é só confirmar", "Combinado"],
    ["Posso reservar, é só confirmar", "ok, obrigado"],
    ["Se quiser, envio-lhe já o contrato.", "Perfeito, obrigada"],
    ["I can book it for you, just let me know.", "Great, thanks"],
    ["Si quieres te aparto una.", "Vale, gracias"],
    ["Il suffit de me dire oui pour valider.", "D'accord, merci"],
    ["Onaylarsanız randevuyu oluşturuyorum, lütfen bildirin.", "tamam, teşekkürler"],
    ["需要的话我可以帮您预订", "好的，谢谢"],
    ["Quer que mantenha a reserva?", "não"],
    ["Quer que mantenha a reserva?", "Não, obrigado"],
    ["Quer ajuda com a mudança ou prefere cancelar?", "não"],
    ["Um momento, vou verificar.", "ok, obrigado"],
    [AFIRMA, "Combinado"],
    [AFIRMA, "ok"],
    [AFIRMA, "👍"],
    [AFIRMA, "Sim, obrigado"],
    ["Posso ajudar em mais alguma coisa?", "Sim, obrigado"],
    ["Posso ajudar em mais alguma coisa?", "ok"],
  ])("%s then %s", (nossa, cliente) => expect(calado([nossa], cliente)).toBe(false));

  it("an invitation is not hidden by what we said after it", () => {
    expect(calado(["Posso reservar, é só confirmar", AFIRMA], "ok, obrigado")).toBe(false);
  });

  it("reads every message since our last complete answer", () => {
    expect(calado([AFIRMA], "Qual é a morada", "obrigado")).toBe(false);
    expect(calado([AFIRMA], "obrigado", "até logo")).toBe(true);
  });
});

describe("words nobody listed are never courtesy, not even next to a thank-you", () => {
  it.each([
    "Obrigado, mas a cremalheira encravou", "Valeu, só que o treco pifou de novo", "Thanks, though the sprocket went kaput",
    "Gracias, pero el cachivache cruje", "Merci, sauf que le bidule grince", "Teşekkürler, yalnız zımbırtı gıcırdıyor", "谢谢，不过那玩意儿又嘎吱响",
    "A cremalheira encravou", "O treco pifou", "The sprocket went kaput", "El cachivache cruje", "Le bidule grince", "Zımbırtı gıcırdıyor", "那玩意儿嘎吱响",
  ])("%s", (corpo) => expect(calado([AFIRMA], corpo)).toBe(false));
});

describe("what is never courtesy", () => {
  it.each(["obrigado?", "123456789, obrigado", "obrigado 🆘", "Ajuda, obrigado", "ajuda", "obrigado, e o preço", "谢谢？", "ok", "bom dia", "Obrigado pela encomenda partida", "", null])(
    "%s",
    (corpo) => expect(nadaPedido([texto(corpo)], [])).toBe(false),
  );
  it("a file, a voice note or nothing at all", () => {
    expect(nadaPedido([{ type: "audio", body: "obrigado" }], [])).toBe(false);
    expect(nadaPedido([], [])).toBe(false);
  });
});

describe("a message of ours that only asks to wait", () => {
  it.each([
    "Um momento, vou verificar.",
    "Vou já tratar disso",
    "Dê-me só um bocadinho",
    "Peraí que eu já vejo",
    "Give me a moment",
    "Let me pull up your details",
    "Ya te averiguo",
    "Je vais voir ça",
    "Lo consulto y te digo",
    "I'm checking this now.",
    "稍等，我查一下",
  ])("%s", (nossa) => expect(soPedeParaEsperar(nossa)).toBe(true));
  it.each([
    "Leva um minuto a abrir a conta.",
    "Un momento ideal para reservar es la mañana.",
    "L'inscription prend une minute.",
    "O plano anual custa 100 euros.",
    "Vou verificar: qual é o seu número de cliente?",
    AFIRMA,
  ])("not: %s", (nossa) => expect(soPedeParaEsperar(nossa)).toBe(false));
});
