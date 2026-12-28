/**
 * OS QUADROS PRONTOS, POR TIPO DE NEGÓCIO.
 *
 * Existem por duas razões, e a segunda é a que importa mais:
 *
 * 1. São o PLANO B. Quando a chave de IA não está no lugar, não tem saldo, ou o
 *    provedor devolve algo que não vira funil, o passo continua entregando um
 *    quadro que faz sentido — em vez de devolver a pessoa ao funil de
 *    e-commerce que o gatilho semeou. Falhar fechado na ação, aberto na
 *    informação: a tela diz que a sugestão não veio e mostra os prontos.
 *
 * 2. São a RÉGUA. É contra estes exemplos que a sugestão da IA é pedida e
 *    comparada. Sem um alvo concreto, "sugira um funil" devolve cinco colunas
 *    com nomes de manual de vendas ("Prospecção", "MQL", "Fundo de funil") que
 *    não são o que o dono de uma clínica chama as coisas.
 *
 * ⚠️ TODA ETAPA CARREGA O PASSO. Um pacote que só desse os nomes trocaria um
 * quadro errado por um quadro certo e igualmente parado — ver o cabeçalho de
 * `proposta-de-funil.ts` para a medição.
 */
import type { Idioma } from "@/lib/i18n/idiomas";
import type { PropostaDeFunil } from "@/lib/onboarding/proposta-de-funil";

export interface PacoteDeFunil {
  id: string;
  /**
   * Como o dono reconhece o próprio negócio nesta lista. Não é o nome do nicho
   * no material de marketing ("vertical de saúde") — é o que ele responderia se
   * alguém perguntasse o que ele faz.
   */
  comoSeApresenta: string;
  proposta: PropostaDeFunil;
}

export const PACOTES: readonly PacoteDeFunil[] = [
  {
    id: "clinica",
    comoSeApresenta: "Clínica, consultório ou salão",
    proposta: {
      nome: "Agendamentos",
      etapas: [
        { nome: "Novo contato", passo: "new" },
        { nome: "Já respondi", passo: "contacted" },
        { nome: "Entendendo o caso", passo: "qualifying" },
        { nome: "Quer agendar", passo: "qualified" },
        { nome: "Escolhendo horário", passo: "negotiating" },
        { nome: "Consulta marcada", passo: "won" },
        { nome: "Não vai marcar", passo: "lost" },
      ],
    },
  },
  {
    id: "imobiliaria",
    comoSeApresenta: "Imobiliária ou corretor",
    proposta: {
      nome: "Interessados",
      etapas: [
        { nome: "Novo interessado", passo: "new" },
        { nome: "Já respondi", passo: "contacted" },
        { nome: "Entendendo o que procura", passo: "qualifying" },
        { nome: "Sei o que oferecer", passo: "qualified" },
        { nome: "Visitando imóveis", passo: "negotiating" },
        { nome: "Fechou negócio", passo: "won" },
        { nome: "Desistiu", passo: "lost" },
      ],
    },
  },
  {
    id: "servicos",
    comoSeApresenta: "Serviços, agência ou obra",
    proposta: {
      nome: "Orçamentos",
      etapas: [
        { nome: "Pedido novo", passo: "new" },
        { nome: "Já respondi", passo: "contacted" },
        { nome: "Entendendo o projeto", passo: "qualifying" },
        { nome: "Orçamento enviado", passo: "qualified" },
        { nome: "Negociando", passo: "negotiating" },
        { nome: "Fechou", passo: "won" },
        { nome: "Não fechou", passo: "lost" },
      ],
    },
  },
  {
    id: "curso",
    comoSeApresenta: "Curso, mentoria ou infoproduto",
    proposta: {
      nome: "Matrículas",
      etapas: [
        { nome: "Novo interessado", passo: "new" },
        { nome: "Já respondi", passo: "contacted" },
        { nome: "Tirando dúvidas", passo: "qualifying" },
        { nome: "Quer entrar", passo: "qualified" },
        { nome: "Fechando condições", passo: "negotiating" },
        { nome: "Matriculado", passo: "won" },
        { nome: "Desistiu", passo: "lost" },
      ],
    },
  },
  {
    id: "loja",
    comoSeApresenta: "Loja — online ou de rua",
    proposta: {
      nome: "Vendas",
      etapas: [
        { nome: "Novo contato", passo: "new" },
        { nome: "Já respondi", passo: "contacted" },
        { nome: "Escolhendo o produto", passo: "qualifying" },
        { nome: "Vai levar", passo: "qualified" },
        { nome: "Aguardando pagamento", passo: "negotiating" },
        { nome: "Pedido pago", passo: "won" },
        { nome: "Não comprou", passo: "lost" },
      ],
    },
  },
  {
    id: "generico",
    // Último de propósito: quem não se reconhece em nenhum dos outros já leu
    // todos antes de chegar aqui.
    comoSeApresenta: "Outro tipo de negócio",
    proposta: {
      nome: "Clientes",
      etapas: [
        { nome: "Novo contato", passo: "new" },
        { nome: "Já respondi", passo: "contacted" },
        { nome: "Entendendo a necessidade", passo: "qualifying" },
        { nome: "Proposta enviada", passo: "qualified" },
        { nome: "Negociando", passo: "negotiating" },
        { nome: "Fechou", passo: "won" },
        { nome: "Não fechou", passo: "lost" },
      ],
    },
  },
] as const;


const NOMES_EN: Record<string, string> = {
  "Agendamentos": "Bookings",
  "Interessados": "Interested leads",
  "Orçamentos": "Quotes",
  "Matrículas": "Enrollments",
  "Vendas": "Sales",
  "Clientes": "Clients",
  "Novo contato": "New contact",
  "Novo interessado": "New interested lead",
  "Pedido novo": "New request",
  "Já respondi": "Replied",
  "Entendendo o caso": "Understanding the case",
  "Entendendo o que procura": "Understanding what they need",
  "Entendendo o projeto": "Understanding the project",
  "Entendendo a necessidade": "Understanding the need",
  "Tirando dúvidas": "Answering questions",
  "Quer agendar": "Wants to book",
  "Sei o que oferecer": "Know what to offer",
  "Quer entrar": "Wants to join",
  "Escolhendo o produto": "Choosing the product",
  "Escolhendo horário": "Choosing a time",
  "Visitando imóveis": "Viewing properties",
  "Orçamento enviado": "Quote sent",
  "Proposta enviada": "Proposal sent",
  "Vai levar": "Ready to buy",
  "Fechando condições": "Closing terms",
  "Aguardando pagamento": "Awaiting payment",
  "Negociando": "Negotiating",
  "Consulta marcada": "Appointment booked",
  "Fechou negócio": "Deal closed",
  "Fechou": "Closed",
  "Pedido pago": "Order paid",
  "Matriculado": "Enrolled",
  "Não vai marcar": "Will not book",
  "Desistiu": "Dropped out",
  "Não fechou": "Did not close",
  "Não comprou": "Did not buy",
};

const NOMES_ES: Record<string, string> = {
  "Agendamentos": "Citas",
  "Interessados": "Interesados",
  "Orçamentos": "Presupuestos",
  "Matrículas": "Matrículas",
  "Vendas": "Ventas",
  "Clientes": "Clientes",
  "Novo contato": "Nuevo contacto",
  "Novo interessado": "Nuevo interesado",
  "Pedido novo": "Nuevo pedido",
  "Já respondi": "Ya respondí",
  "Entendendo o caso": "Entendiendo el caso",
  "Entendendo o que procura": "Entendiendo qué busca",
  "Entendendo o projeto": "Entendiendo el proyecto",
  "Entendendo a necessidade": "Entendiendo la necesidad",
  "Tirando dúvidas": "Resolviendo dudas",
  "Quer agendar": "Quiere agendar",
  "Sei o que oferecer": "Sé qué ofrecer",
  "Quer entrar": "Quiere entrar",
  "Escolhendo o produto": "Eligiendo el producto",
  "Escolhendo horário": "Eligiendo horario",
  "Visitando imóveis": "Visitando inmuebles",
  "Orçamento enviado": "Presupuesto enviado",
  "Proposta enviada": "Propuesta enviada",
  "Vai levar": "Va a comprar",
  "Fechando condições": "Cerrando condiciones",
  "Aguardando pagamento": "Esperando pago",
  "Negociando": "Negociando",
  "Consulta marcada": "Cita agendada",
  "Fechou negócio": "Negocio cerrado",
  "Fechou": "Cerró",
  "Pedido pago": "Pedido pagado",
  "Matriculado": "Matriculado",
  "Não vai marcar": "No va a agendar",
  "Desistiu": "Desistió",
  "Não fechou": "No cerró",
  "Não comprou": "No compró",
};

const NOMES_FR: Record<string, string> = {
  "Agendamentos": "Rendez-vous",
  "Interessados": "Prospects",
  "Orçamentos": "Devis",
  "Matrículas": "Inscriptions",
  "Vendas": "Ventes",
  "Clientes": "Clients",
  "Novo contato": "Nouveau contact",
  "Novo interessado": "Nouveau prospect",
  "Pedido novo": "Nouvelle demande",
  "Já respondi": "J'ai répondu",
  "Entendendo o caso": "Compréhension du cas",
  "Entendendo o que procura": "Compréhension de la recherche",
  "Entendendo o projeto": "Compréhension du projet",
  "Entendendo a necessidade": "Compréhension du besoin",
  "Tirando dúvidas": "Réponses aux questions",
  "Quer agendar": "Veut prendre rendez-vous",
  "Sei o que oferecer": "Je sais quoi proposer",
  "Quer entrar": "Veut s'inscrire",
  "Escolhendo o produto": "Choix du produit",
  "Escolhendo horário": "Choix de l'horaire",
  "Visitando imóveis": "Visites de biens",
  "Orçamento enviado": "Devis envoyé",
  "Proposta enviada": "Proposition envoyée",
  "Vai levar": "Va acheter",
  "Fechando condições": "Finalisation des conditions",
  "Aguardando pagamento": "En attente de paiement",
  "Negociando": "Négociation",
  "Consulta marcada": "Rendez-vous pris",
  "Fechou negócio": "Affaire conclue",
  "Fechou": "Conclu",
  "Pedido pago": "Commande payée",
  "Matriculado": "Inscrit",
  "Não vai marcar": "Ne prendra pas rendez-vous",
  "Desistiu": "A renoncé",
  "Não fechou": "Non conclu",
  "Não comprou": "N'a pas acheté",
};

/** Only the names that differ from the Brazilian ones; the rest read the same in Portugal. */
const NOMES_PT_PT: Record<string, string> = {
  "Novo contato": "Novo contacto",
  "Entendendo o caso": "A perceber o caso",
  "Entendendo o que procura": "A perceber o que procura",
  "Entendendo o projeto": "A perceber o projeto",
  "Entendendo a necessidade": "A perceber a necessidade",
  "Tirando dúvidas": "A esclarecer dúvidas",
  "Escolhendo o produto": "A escolher o produto",
  "Escolhendo horário": "A escolher horário",
  "Visitando imóveis": "A visitar imóveis",
  "Fechando condições": "A fechar condições",
  "Aguardando pagamento": "A aguardar pagamento",
  "Negociando": "A negociar",
};

const NOMES_NL: Record<string, string> = {
  "Agendamentos": "Afspraken",
  "Interessados": "Geïnteresseerden",
  "Orçamentos": "Offertes",
  "Matrículas": "Inschrijvingen",
  "Vendas": "Verkoop",
  "Clientes": "Klanten",
  "Novo contato": "Nieuw contact",
  "Novo interessado": "Nieuwe geïnteresseerde",
  "Pedido novo": "Nieuwe bestelling",
  "Já respondi": "Beantwoord",
  "Entendendo o caso": "Situatie verkennen",
  "Entendendo o que procura": "Wensen verkennen",
  "Entendendo o projeto": "Project verkennen",
  "Entendendo a necessidade": "Behoefte verkennen",
  "Tirando dúvidas": "Vragen beantwoorden",
  "Quer agendar": "Wil een afspraak maken",
  "Sei o que oferecer": "Aanbod bepaald",
  "Quer entrar": "Wil zich inschrijven",
  "Escolhendo o produto": "Product kiezen",
  "Escolhendo horário": "Tijdstip kiezen",
  "Visitando imóveis": "Bezichtigingen",
  "Orçamento enviado": "Offerte verstuurd",
  "Proposta enviada": "Voorstel verstuurd",
  "Vai levar": "Wil kopen",
  "Fechando condições": "Voorwaarden afspreken",
  "Aguardando pagamento": "Wacht op betaling",
  "Negociando": "In onderhandeling",
  "Consulta marcada": "Consult ingepland",
  "Fechou negócio": "Verkoop afgerond",
  "Fechou": "Afgerond",
  "Pedido pago": "Bestelling betaald",
  "Matriculado": "Ingeschreven",
  "Não vai marcar": "Maakt geen afspraak",
  "Desistiu": "Afgehaakt",
  "Não fechou": "Niet doorgegaan",
  "Não comprou": "Niet gekocht",
};

// Exhaustive by type: a language the registry promotes does not compile without its names here.
const NOMES: Record<Exclude<Idioma, "pt-BR">, Record<string, string>> = {
  en: NOMES_EN,
  "pt-PT": NOMES_PT_PT,
  es: NOMES_ES,
  fr: NOMES_FR,
  nl: NOMES_NL,
};

/** Preserves the pipeline's structure while presenting names in the reader's language. */
export function localizarProposta(proposta: PropostaDeFunil, idioma: Idioma): PropostaDeFunil {
  if (idioma === "pt-BR") return proposta;
  const mapa = NOMES[idioma];
  return {
    ...proposta,
    nome: mapa[proposta.nome] ?? proposta.nome,
    etapas: proposta.etapas.map((e) => ({ ...e, nome: mapa[e.nome] ?? e.nome })),
  };
}

/**
 * O pacote de último recurso.
 *
 * Existe como CONSTANTE e não como `PACOTES[0]` porque quem chama precisa de uma
 * garantia de que sempre há um: um índice fixo numa lista editável é a promessa
 * que se quebra na primeira reordenação, e o desfecho seria uma tela de
 * onboarding com `undefined` no lugar do quadro.
 */
export const PACOTE_PADRAO: PacoteDeFunil =
  PACOTES.find((p) => p.id === "generico") ??
  (() => {
    throw new Error("PACOTES sem o pacote genérico — ele é o último recurso do passo do funil");
  })();
