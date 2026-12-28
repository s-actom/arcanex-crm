/**
 * Words of a request for a person, by class, in the four languages that share one word order.
 * Turkish and Chinese have their own modules.
 *
 * Classes:
 *   W  what the customer wants or asks for ("quero", "I need")
 *   A  asking whether or how it can be done, and not managing to ("posso", "can I", "how do I")
 *   C  getting in contact, followed by "with"        c  the same, conjugated ("como falo")
 *   J  getting in contact with a direct object       F  finding or seeing
 *   T  passing on, ambiguous without "me"            U  passing on, clear by itself
 *   D  giving, takes the person directly             K  calling somebody over
 *   V  the same, and also said of a manager          E  existence ("is there", "tem")
 *   L  attending, answering or calling               l  helping
 *   m  the same with "me" in the word ("llamarme")
 *   P  somebody who attends customers                R  somebody in charge
 *   G  "a person"        Q  "someone"                H  a department or a team
 *   h  a noun that qualifies the person ("account")  j  available
 *   r  real, of flesh and blood                      B  a machine
 *   N  negation before the verb                      p  negation after it (French)
 *   n  the noun of "no need to"                      b  "I think"
 *   M  mine, so not somebody at this company         Y  yours
 *   X  shows it is about somewhere else              y  why
 *   S  you, they                                     s  I, we
 *   o  me, us                                        q  that, who
 *   d  article                                       e  of, from, in
 *   w  with                                          t  to
 *   i  auxiliary verb                                f  filler
 *   z  please, now
 *   k  "pass to", with nothing in between
 *   O  "nobody"                                  g  "I only speak"
 *   u  "this", an object: what comes next is another clause
 *   I  asking or telling somebody to do something
 *   v  "tired of"
 *   a  "yes, we do": the message answers its own question
 *   |  ends what was being said ("não obrigado", "quero saber se")
 * A word that has two uses gets the class the rules need it for.
 */
import type { Lexicon } from "@/lib/ai/handoff/tagged-text";

/**
 * The forms of a regular verb that ask or offer, never the past: "o atendente me ligou" is a
 * report. A stem that changes before "e" is written with both: "lig/ligu", "comunic/comuniqu".
 */
const forms = (stems: string, endings: string, endingsWithE: string) =>
  stems
    .split(/\s+/u)
    .filter(Boolean)
    .flatMap((stem) => {
      const [plain = "", beforeE = plain] = stem.split("/");
      return [
        ...endings.split(" ").map((ending) => plain + ending),
        ...endingsWithE.split(" ").map((ending) => beforeE + ending),
      ];
    })
    .join(" ");
const portuguese = (stems: string) => forms(stems, "a am ar arem asse assem aria ariam ando", "e em");
const spanish = (stems: string) => forms(stems, "a an as ar ara aran aria arian ando", "e en es");
const french = (stems: string) => forms(stems, "er ait", "e es ez ent iez era erait eraient");

/** Adds the plural of each single word; a form that does not exist does no harm. */
const people = (words: string) =>
  words.split(/\s+/u).flatMap((word) => (word.includes("_") || word.endsWith("s") ? [word] : [word, `${word}${/[rl]$/u.test(word) ? "es" : ""}`, `${word}s`])).join(" ");

const PORTUGUESE: Lexicon = {
  "|": "saber_se saber_como saber_quando nao_obrigado nao_obrigada nao_e_isso nao_entao nao_mas",
  W: `melhor_eu devo devia deveria deviamos faca_com_que facam_com_que quero queria quereria qro qero kero qria queremos queriamos gostaria gostava gostariamos gostavamos adoraria
    preciso precisava precisaria precisamos precisando necessito necessitava necessitamos pretendo pretendia desejo
    desejava desejaria prefiro preferia preferiria exijo exigimos solicito solicitamos peco pedia pedi pedimos
    agradeco agradecia querendo insisto tento tentei tentando tenho_de tenho_que tenho_mesmo_de tenho_mesmo_que
    tenho_q era_bom seria_bom era_para era_pra temos_de temos_que vou_querer vou_precisar vou_ter_que vou_ter_de vamos_ter_que vamos_ter_de vai_ter_que faco_questao`,
  A: `que_horas numero_para numero_pra telefone_para telefone_pra contato_para contato_pra contacto_para rola posso podia poderia podemos poderiamos consigo conseguia conseguiria conseguimos conseguindo consegue conseguem
    consegui pode podem poderiam podiam da_para da_pra da_p daria_para daria_pra dava_para dava_pra tem_como teria_como
    ha_como ha_forma ha_maneira tem_jeito possivel possibilidade como onde sera deixa deixe deixem deixar deixam
    impossivel dificil complicado permite permitam poder quando possa possam possamos consiga`,
  C: `tirar_uma_duvida tirar_duvidas esclarecer_uma_duvida esclarecer_duvidas trocar_umas_palavras trocar_palavras reclamar tratar contactado contactada contatado contatada ajudado ajudada ouvido ouvida falar conversar dialogar contato contacto comunicar resolver negociar atendimento atendido atendida atendidos
    atendidas em_contato em_contacto trocar_ideia trocar_uma_ideia trocar_umas_ideias bater_um_papo conversa
    uma_palavra uma_palavrinha chamada ligacao`,
  c: "falo fala fale falando falamos converso conversando falasse",
  J: `ligacao_de chamada_de contacto_de contato_de retorno_de ${portuguese("contat contact")} alcancar ajuda_de atendimento_de`,
  F: "chegar apanhar encontrar achar",
  T: `pasem pasa ${portuguese("pass lig/ligu mand coloc/coloqu bot jog/jogu envi lev")} poe ponha ponham`,
  U: `passame passeme transfirame encaminheme transferido transferida encaminhado encaminhada redirecionado redirecionada ${portuguese("encaminh direcion redirecion reencaminh conect")} transfere transferem transferir transferirem
    transferisse transferissem transferiria transfira transfiram por_me me_da me_de da_me de_me`,
  D: `${portuguese("arranj arrum")} deem dessem`,
  K: "chama chame chamem aciona acione acionem cade kd onde_esta onde_anda",
  V: "chamar acionar chamasse chamassem chamarem",
  E: "tem teria existe existem ha haveria havera tera",
  L: `encarregar_se ocupar_se ligame ligueme dar_um_retorno dar_retorno dar_uma_ligada dar_um_toque dar_um_alo atendendo respondendo entrasse_em_contato entrasse_em_contacto entre_em_contato entre_em_contacto entrem_em_contato entrem_em_contacto atende atendem atender atenderem atenda atendam atendesse atendessem atenderia responde respondem responder
    responderem responda respondam respondesse respondessem ${portuguese("retorn")} assuma assumir assume entrasse entrassem`,
  l: `perceba percebe percebam trata tratam ${portuguese("ajud explic/expliqu cuid analis verific/verifiqu")} resolva resolve resolvam resolvesse esclarecer
    esclareca entenda entende entendesse trate tratem tratasse saiba sabe soubesse veja vejam olhem`,
  P: people(`assistencia_humana ajuda_humana contato_humano contacto_humano suporte_humano umas_pessoas umano umana asistente asistentes umatendente umhumano atentende membro membros atendente atendentes humano humana humanos ser_humano seres_humanos operador operadora operadores
    apoio_ao_cliente servico_ao_cliente servico_de_apoio atendimento_ao_cliente atendimento_humano assistente_humano
    assistente_humana agente_humano consultor consultora consultores representante representantes funcionario funcionaria
    funcionarios colaborador colaboradora colega colegas comercial vendedor vendedora vendedores especialista
    tecnico tecnica tecnicos assistente assistentes agente agentes analista recepcionista rececionista`),
  R: people(`jerente jerentes quem_trata quem_cuida quem_decide quem_manda quem_resolve quem_responde_por quem_e_responsavel gerente gerentes gerencia supervisor supervisora supervisao responsavel responsaveis encarregado encarregada gestor gestora
    dono dona proprietario proprietaria chefe chefia patrao patroa diretor diretora director directora coordenador
    coordenadora superior pessoa_responsavel pessoa_encarregada`),
  H: `gabinete escritorio balcao equipa equipe time pessoal setor sector departamento area financeiro vendas cobranca faturacao faturamento
    recepcao rececao secretaria sac central suporte apoio loja empresa administracao`,
  G: "pecoa pesoa umapessoa umapesoa pessoa pessoas gente",
  Q: "alguem esta_alguem",
  r: "de_verdade real reais verdadeiro verdadeira de_carne_e_osso a_serio vivo viva",
  B: `robo robos bot bots chatbot maquina maquinas ia inteligencia_artificial automatico automatica virtual virtuais
    digital atendimento_automatico eletronico gravacao`,
  N: "nem_pensar_em nem_penso_em em_vez_de ao_inves_de em_lugar_de escusa_de_me escusam_de_me escusado_de_me deixem_de_me parem_de_me pare_de_me evitem_me nao n nem nunca jamais sem tampouco escusa escusam escusado dispenso dispensa evito evitar deixem_de parem_de pare_de",
  n: "necessidade interesse vontade intencao a_fim afim necessario vale_a_pena precisa precisam quer tenciono",
  b: "acho creio penso acredito parece",
  M: "meu minha meus minhas nosso nossa nossos nossas dele dela deles delas",
  Y: "seu sua seus suas vosso vossa vossos vossas teu tua",
  X: "la_em_casa em_casa no_trabalho interessado interessada",
  y: "por_que porque pq pk",
  S: "voce vc voces vcs vce ele ela eles elas",
  s: "eu a_gente",
  o: "mi cmg me nos mim comigo te lhe conosco connosco",
  q: "que q quem",
  d: "o a os as um uma uns umas algum alguma alguns algumas qualquer outro outra este esta esse essa aquele aquela nenhum nenhuma",
  e: "nessa nesse neste nesta naquele naquela deste desta desse dessa de do da dos das dum duma em no na num numa daqui dai dali",
  w: "cm com c co cum por pelo pela",
  t: "para pra pro pros pras p ao aos ate",
  i: `seja sejam faco faz fazendo ter ir vir estar ficar querer precisar tentar voltar ser estou to tou tava estava vou vai vao iria fazer dar
    e foi seria era fosse estao sido continuar entrar conseguir`,
  j: "desse_lado deste_lado do_lado_de_la do_outro_lado por_tras atras_disso ao_telefone no_telefone na_linha disponivel disponiveis livre online",
  z: `por_gentileza por_favor se_faz_favor pf pfv pfvr pff pls plis obrigado obrigada urgente urgencia urgentemente agora ja
    neste_momento imediatamente hoje rapido o_mais_rapido_possivel quanto_antes se_possivel gentileza`,
  f: `aqui ai la so ainda mais muito mesmo tambem bem primeiro pelo_menos entao novamente de_novo outra_vez diretamente
    direto directamente pessoalmente ne ta hein viu moca moco amigo amiga po cara uai oi ola bom_dia boa_tarde boa_noite
    alo opa eh ah tipo assim logo vez vezes favor sim ok enfim olha mano afinal apenas somente antes`,
  u: "meu_caso meu_problema meu_pedido minha_encomenda minha_situacao minha_conta minha_reclamacao minha_fatura meu_assunto minha_duvida minhas_duvidas minha_questao isto disto nisto isso disso nisso aquilo",
  k: "passa_pro passa_pra passa_para passe_para passe_pro passa_ao passe_ao passa_a passem_para passem_ao",
  O: "ninguem",
  g: "so_falo so_converso so_trato so_resolvo so_quero_falo",
  a: "temos sim_temos sim_, claro_temos tem_sim tem_nao nao_temos claro_que_sim",
  v: "cansei_de cansado_de cansada_de farto_de farta_de cheio_de cheia_de saturado_de saturada_de",
  I: "peca pede pecam pedem pedir pedirem diz diga digam dizer avisa avise avisem avisar da_um_jeito_de de_um_jeito_de",
};

const ENGLISH: Lexicon = {
  W: `i_should we_should feel_better i_ned want need wanna wish prefer rather demand insist require wanted needed gotta must would_like would_love would_prefer
    would_rather would_appreciate i'd_like i'd_love i'd_prefer i'd_rather id_like id_love id_prefer id_rather like_to asking ask_for
    asked_for asking_for trying tried try request requesting looking_to hoping appreciate have_to beg
    can_i_have could_i_have may_i_have can_i_get could_i_get may_i_get can_we_get let_me_have`,
  A: `when_will let what's_the_best_way what_is_the_best_way best_way_to number_to way_to would_you_mind can could may might how possible possibility any_way chance able can't cant cannot couldn't couldnt unable
    impossible where who_can who_could who_do who_should allow`,
  C: `discussing communicating conversing conversation conversations tlk phone_call a_call complain complaining contacted called handled reviewed looked_at dealt_with talk speak chat converse discuss communicate correspond deal talking speaking chatting dealing get_in_touch in_touch
    in_contact a_word a_chat a_conversation liaise get_through helped assisted served attended get_to_talk get_to_speak`,
  J: "a_call_from a_callback_from call_from callback_from reach contact get_hold_of get_a_hold_of get_ahold_of hold_of reaching contacting get_to help_from assistance_from",
  F: "find see",
  T: "put pass bring hand patch send take route pull direct move",
  U: "transfer connect redirect forward escalate switch reroute transferring connecting transferred connected",
  D: "getting get give",
  V: "call fetch grab",
  E: "is_there are_there there_is do_you_have have_you_got you_have you_got",
  L: `take_over answering phone ring attend answer respond reply write message text take_over step_in reach_out get_back_to join`,
  l: "look_into looking_into look_at help assist solve handle fix explain understand understands knows",
  P: people(`assistant assistants human_assistance human_help human_service human_contact human_interaction member members member_of agent agents human humans human_being human_beings operator operators representative representatives rep reps
    advisor adviser advisors consultant salesperson salesman saleswoman employee customer_service
    customer_support customer_care attendant receptionist technician specialist associate colleague colleagues clerk csr`),
  R: people("manger whoever_is_in_charge whoever's_in_charge who_is_in_charge whoever_handles whoever_deals_with whoever_runs somebody_in_charge someone_in_charge manager managers supervisor supervisors boss owner director superior superiors team_leader team_lead person_in_charge management"),
  H: `team staff support sales billing service desk department store shop branch company helpdesk help_desk reception
    accounts shipping refunds returns finance warranty delivery repairs marketing`,
  h: "customer product account technical tech front duty shift restaurant hotel clinic floor office legal repair human_support staff_member",
  G: "person persons people individual",
  Q: "someone somebody anyone anybody some_one some_body any_one",
  r: "real live actual living true genuine proper",
  B: "bot bots robot robots machine ai chatbot virtual automated automatic computer recording artificial",
  N: `rather_than instead_of not never don't dont doesn't doesnt didn't didnt won't wont wouldn't wouldnt shouldn't without stop quit no neither nor
    needn't isn't isnt aren't haven't avoid no_longer do_not`,
  n: "necessary interested point reason use desire intention",
  b: "think believe guess suppose feel",
  M: "my our his her their mine",
  Y: "your ur",
  X: "at_home at_work else's abroad",
  y: "why how_come",
  S: "you they he she ya u",
  s: "i im i'm ive i've we",
  o: "me_on us_on me us myself",
  q: "whoever that who whom which",
  d: `a an the some any one another other this these one_of one_of_the `,
  e: "of from in at",
  w: "wth wiht with w to too by",
  t: "through over into onto up",
  i: "bother be am is are was been being go going do have had keep start if would will i'll gonna it it's",
  j: "alive over_there on_the_other_end behind on_the_phone on_the_line on_the_other_side on_the_other_end available around free online",
  z: `please pls plz now asap immediately urgently urgent today thanks thank_you right_now right_away straight_away kindly
    at_once quickly`,
  f: `for in_person just really here there also actually directly again instead first already simply ok okay so well hi hello hey
    even maybe perhaps finally alone else back only soon quick somehow times time honestly seriously much yes sorry and`,
  x: "do_i_have_to do_i_need_to must_i",
  m: "give_me_a_ring give_me_a_call give_us_a_call give_me_a_callback give_me_a_shout give_me_a_bell call_me call_me_back phone_me ring_me",
  O: "nobody no_one noone",
  "|": "know_if know_whether know_how know_when",
  g: "only_talk only_speak only_deal",
  a: "yes_we yes_, we_do of_course_we",
  v: "done tired_of sick_of fed_up_with fed_up_of had_enough_of done_with",
  u: "my_case my_issue my_problem my_order my_account my_bill my_complaint my_request my_question my_questions my_situation my_ticket",
  I: "ask tell have make",
  c: "speaks talks",
};

/** Spanish writes "me" onto the verb: "pásame", "comuníqueme", "llamarme". */
const withMe = (verbs: string) => verbs.split(/\s+/u).filter(Boolean).map((verb) => `${verb}me`).join(" ");
const SPANISH_PASS_ON = `pasa pase pasen pasar pasad comunica comunique comuniquen comunicar transfiere transfiera
  transfieran transferir deriva derive deriven derivar redirige redirija redirijan redirigir conecta conecte conecten
  conectar pon ponga pongan poner enlaza enlace enlacen enlazar manda mande manden mandar lleva lleve`;
const SPANISH_ATTEND = `atiende atienda atiendan atender llama llame llamen llamar contacta contacte contacten contactar
  ayuda ayude ayuden ayudar responde responda respondan responder escribe escriba escriban escribir`;

const SPANISH: Lexicon = {
  u: "mi_caso mi_problema mi_pedido mi_cuenta mi_factura mi_queja mi_situacion mis_dudas mi_duda mi_consulta esto eso",
  W: `deberia deberiamos haga_que hagan_que haz_que quiero kiero quisiera queria quisieramos queremos necesito necesitaba necesitamos necesitaria deseo desearia deseamos
    prefiero preferiria exijo exigimos solicito solicitamos pido pedi pedimos requiero me_gustaria me_urge me_encantaria
    tengo_que debo intento intentando trato insisto agradeceria agradezco nesecito necesitando queriendo ocupo`,
  A: `a_que_hora numero_para telefono_para a_que_numero_llamo pueda puedan pudiera puedo podria podriamos puede pueden podrian podrias puedes podemos se_puede posible hay_forma hay_manera hay_modo como
    dejame deja dejen dejeme dejenme permitame permitanme donde imposible dificil logro consigo poder cuando`,
  C: `apoyo busco_hablar busco_contactar quejarme quejarnos contactado contactada ayudado ayudada hablar ablar charlar platicar conversar comunicarnos chatear dialogar tratar en_contacto en_comunicacion
    atendido atendida hablarle entenderme contacto conversacion`,
  c: "devuelva_la_llamada hablo hable hablando comunico converso",
  J: `llamada_de ${spanish("contact")} atencion_de ayuda_de`,
  F: "localizar ubicar encontrar dar_con",
  T: `pasa pase pasen pasar pasan pasas comunica comunique comuniquen comunicar comunican comunicas pone ponga pongan poner
    pon conecta conecte conecten conectar conectan manda mande mandar lleva lleve envia envie enviar`,
  U: `transferido transferida derivado derivada transfiere transfiera transfieran transferir transfieres deriva derive deriven derivar redirige redirija redirigir
    ${withMe(SPANISH_PASS_ON)}`,
  D: "consigueme consigame dame deme denme",
  V: "llama llame llamen llamar llamale",
  E: "hay tienen tienes tiene habra existe existen",
  L: `encargarse ocuparse atendiendo contestando contesta contesten conteste contestar contestara atienda atiendan atender atienden atiende atendiera responda respondan responder escriba`,
  m: withMe(SPANISH_ATTEND),
  l: "lleva_mi se_ocupa se_encarga ayude ayuden ayudar resuelva resolver explique explicarme sepa entienda",
  P: people(`personal_real personal_humano personal_de su_personal asistencia_humana ayuda_humana trato_humano contacto_humano asesoras empleados empleadas tecnicos tecnicas especialistas consultores companeros companeras comerciales ejecutivos ejecutivas miembro miembros asesor asesora asesores agente agentes humano humana humanos ser_humano operador operadora operadores representante
    representantes ejecutivo ejecutiva atencion_al_cliente servicio_al_cliente servicio_de_atencion atencion_humana
    asesor_humano asistente_humano agente_humano asistente vendedor vendedora vendedores empleado empleada tecnico tecnica
    especialista consultor consultora colega companero companera comercial dependiente recepcionista`),
  R: people(`encargados jefes supervisores responsables jerente quien_lleva quien_se_encarga quien_manda quien_decide alguien_a_cargo gerente gerencia encargado encargada jefe jefa supervisor supervisora responsable dueno duena director directora
    administrador administradora coordinador coordinadora superior propietario propietaria persona_encargada
    persona_responsable persona_a_cargo manager`),
  H: `equipo ventas soporte cobranza cobranzas facturacion administracion departamento area tienda empresa oficina recepcion caja
    local negocio sucursal servicio postventa finanzas`,
  G: "persona personas gente",
  Q: "alguien",
  r: "real reales verdadero verdadera de_verdad de_carne_y_hueso viva vivo",
  B: `robot robots bot bots maquina maquinas ia inteligencia_artificial virtual virtuales automatico automatica digital
    contestadora chatbot grabacion`,
  N: "nada_de en_vez_de en_lugar_de no ni nunca jamas tampoco sin evitar evito",
  n: "hace_falta falta necesario necesidad ganas interes interesado interesada vale_la_pena necesita necesitan intencion",
  b: "creo pienso considero parece",
  M: "mi mis nuestro nuestra nuestros nuestras",
  Y: "su sus tu tus vuestro vuestra vuestros",
  X: "en_casa en_el_trabajo interesado_en",
  y: "por_que porque pq xq xk",
  S: "usted ustedes ud uds vos ellos ella",
  s: "yo nosotros",
  o: "me nos conmigo te le les",
  q: "que q quien quienes k",
  d: "lo alguno algunas ninguno un una uno unos unas el la los las algun alguna algunos otro otra cualquier este esta ese esa ningun ninguna",
  e: "de del en",
  w: "con kon c por",
  t: "a al hacia para",
  i: "hago estoy estar ser ir voy tener haber he ha han es fue seria vamos volver seguir intentar va estaba quedar era",
  j: "detras del_otro_lado al_telefono en_linea disponible disponibles libre",
  z: `por_favor porfavor porfa porfis plis gracias ahora ya ahorita urgente urgentemente de_inmediato inmediatamente hoy pronto
    cuanto_antes lo_antes_posible en_este_momento rapido`,
  f: `al_habla aqui ahi alli alla solo aun mas mucho mismo tambien bien primero por_lo_menos entonces nuevamente de_nuevo otra_vez
    directamente directo personalmente hola buenas buenos_dias buenas_tardes buenas_noches oye oiga mejor vez veces si ok
    pues bueno amigo amiga eh mira mire realmente simplemente siquiera antes`,
  k: "pasa_con pase_con pasar_con",
  O: "nadie",
  "|": "saber_si saber_como saber_cuando",
  g: "solo_hablo solo_hablare solo_trato",
  a: "si_tenemos tenemos si_,",
  v: "harto_de harta_de cansado_de cansada_de canse_de",
  I: "pedir pedirle pedirles decirle dile digale diganle pidele pidale pidanle haga hagan",
};

const FRENCH: Lexicon = {
  W: `devrais devrions ve il_faut il_faudrait veux voudrais voulais voulons voudrions souhaite souhaiterais souhaiterions souhaitons aimerais aimerions desire
    desirerais prefere prefererais exige exigeons demande demandons besoin faut faudrait dois jveux jvoudrais jveu veu
    voudrai cherche_a essaie essaye tente apprecierais aimerai souhaiterai insiste merci_de`,
  A: `a_quelle_heure a_quel_numero numero_pour quel_numero puije puisje puisse puissent peux puis pourrais pouvez pourriez peut pourrait possible est_ce_que est_ce_qu comment laissez laisse laisser pouvons
    moyen impossible difficile arrive arriver`,
  C: `faites_moi_rappeler fais_moi_rappeler plaindre contactee aidee servi parler discuter echanger dialoguer converser communiquer en_relation en_contact en_ligne en_communication
    avoir_affaire entretenir rappele rappelee recontacte recontactee conversation echange bavarder tchatter chatter traiter`,
  c: "parle parles parlez discute parlions",
  J: "appel_de appel_d joindre contacter aide_de aide_d",
  F: "trouver avoir voir obtenir rencontrer",
  T: `metez passer mettre mettez mets mettent passiez mettiez diriger dirigez orienter orientez envoyer envoyez renvoyez renvoyer`,
  U: `transferee redirigee transferez transferer transfere transferiez redirigez rediriger connectez connecter connecte basculez basculer
    transmettez transmettre`,
  D: "passez passe donnez trouvez",
  V: "appelez appelle appeler",
  E: "il_y_a y_a y_a_t_il avez_vous vous_avez existe_t_il y_aurait_il auriez_vous",
  L: "prendre_le_relais prenne_le_relais s'occuper rappelle rappeler rappelez contacte recontacter repondre reponde repond prenne ecrive",
  l: "s_occupe gere aider aide aidez renseigner renseigne resoudre expliquer explique comprenne comprend",
  P: people(`personnel aide_humaine assistance_humaine contact_humain collegues vendeurs vendeuses techniciens techniciennes representants employes interlocuteurs specialistes umain membre membres conseiller conseillere conseillers conseilleres agent agente agents operateur operatrice humain humaine humains
    etre_humain vendeur vendeuse commercial commerciale representant representante technicien technicienne employe employee
    assistant assistante teleconseiller teleconseillere interlocuteur interlocutrice service_client service_clients
    service_clientele service_commercial collegue specialiste expert standardiste`),
  R: people(`celui_qui_s_occupe celui_qui_gere la_personne_qui_s_occupe qui_de_droit responsable responsables gerant gerante directeur directrice patron patronne manager superieur superviseur
    superviseuse chef cheffe proprietaire direction`),
  H: `equipe service departement boutique magasin entreprise societe support ventes facturation comptabilite accueil sav
    agence bureau`,
  G: "gens personne personnes",
  Q: "quelqu'un quelqu'une qqn qqun quelquun kelkun quelqun",
  r: "vrai vraie vrais vraies reel reelle en_chair_et_en_os physique vivant vivante veritable",
  B: `robot robots bot bots machine machines ia intelligence_artificielle virtuel virtuelle automatique automatiques
    repondeur chatbot ordinateur`,
  N: "au_lieu_de plutot_que_de inutile_de inutile_d ne n sans inutile non ni aucun aucune aucunement evitez arretez",
  p: "pas plus jamais",
  n: "peine necessaire necessite envie interet utile interesse interessee question raison",
  b: "pense crois",
  M: "mon ma mes notre nos",
  Y: "votre vos ton ta tes",
  X: "chez_moi au_travail",
  y: "pourquoi",
  S: "vous tu il elle ils elles",
  s: "je j on",
  o: "moi me m nous",
  q: "celui celle ceux que qu qui",
  d: "un une le la les l quelque ce cet cette autre certain",
  e: "de d du des en dans chez",
  w: "a avec au aux par",
  t: "vers pour",
  i: "fais etre suis est ete ai vais aller va serait sont soit mis mise fait faire en_train as avait c etait",
  j: "au_telephone au_bout_du_fil derriere de_l_autre_cote disponible disponibles libre joignable",
  z: `s_il_vous_plait s_il_te_plait svp stp maintenant urgent urgence d_urgence immediatement tout_de_suite aujourd'hui vite
    rapidement merci des_que_possible au_plus_vite`,
  f: `autre ici juste vraiment aussi encore directement directe plutot bonjour bonsoir salut alors oui ok bien enfin absolument
    fois seulement simplement deja donc eh ben`,
  "|": "savoir_si savoir_comment savoir_quand",
  a: "oui_nous oui_, nous_avons",
  v: "marre_de marre_d ras_le_bol_de fatigue_de fatiguee_de",
  O: "personne_ne personne_n",
  u: "mon_dossier mon_cas mon_probleme ma_commande mon_compte ma_demande ma_facture ma_reclamation ma_question mes_questions ma_situation ca cela ceci",
  I: "demander demandez dites dis faites",
};

/** Without one of these the message names nobody. */
export const PERSON_CLASSES = "PRGQHBO";

/** The words a request hangs on. These are also recognised with one typing slip. */
export const FORGIVEN_WORDS = `
  falar conversar quero queria preciso gostaria pessoa alguem atendente humano operador operadora supervisor gerente
  responsavel funcionario assistente vendedor consultor transferir transfere encaminha colega tecnico representante
  atendimento especialista encarregado
  talk speak human person agent someone somebody connect transfer representative operator manager colleague specialist
  advisor assistant
  hablar necesito quiero quisiera persona alguien asesor agente encargado comunicar comunicarme pasame responsable
  ejecutivo transfiere
  parler voudrais conseiller conseillere humain personne quelqu'un souhaite souhaiterais transferer transferez besoin operateur directeur`;

/** Ordinary words one letter away from one of those, so not slips. */
export const REAL_WORDS = `
  falhar faltar falam falas falou falta falsa pessoal pessoais personal personnel personnels personas personnes parson
  humanas humane conversas conversao converse coleta college consultar consultou consulto consulta consulter consultora
  consultoria precisou precise precisao precis precio precios precisara conversa agora argent agena agents agentes agen
  quedo fallar parter parer manger agende steak spear sneak spark speck tall tale task tank walk manage manages managed manages contract query quern quer
  gerencie gerentes gerencia tecnica tecnicos representan representant especialidad encargo hablas habla hablan parlera
  parlor parley parker querido quieto quiere quiera necesite conseille conseils operado operator operated operate
  humaine humains responsible responsables asesoria transfers transferor transfert transferiu transferee transferi
  comunicado comunicarse direction directeurs someones persons humans`;

/** People one also books with or brings along: "marcar com um especialista" is not a request. */
export const WEAK_PERSON = /^(?:especialist|specialist|expert|tecnic|technic|consult|coleg|colleg|colleague|companer|assist|asist|associate|membr|miembr|member)/u;
/** Done with an employee without wanting to talk: "posso deixar a chave com o atendente?". */
export const DONE_IN_PASSING =
  /^(?:deix|dej|laiss|pag|pay|busc|retir|entreg|levant|recog|recuper|jant|almoc|cen|almorz|din|cas|viaj|voyag|trein|entren|trabalh|trabaj|travaill|estud|etudi)[aei]r$|^(?:leave|pay|collect|pick|drop|lunch|dinner|dine|marry|travel|train|work|study|picture|photo|foto)$/u;
/** "with", among the words of its class. */
export const WITH = /^(?:com|c|cm|cum|con|kon|with|wth|wiht|avec)$/u;

export const LANGUAGES: readonly Lexicon[] = [PORTUGUESE, ENGLISH, SPANISH, FRENCH];
export const PORTUGUESE_INDEX = 0;
