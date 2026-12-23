/**
 * Words of a legal threat, by class, in the four languages that share one word order.
 * The rules that read the classes are in `legal-threat.ts`.
 *
 * Classes:
 *   W  what the customer will do or wants to do ("vou", "I'm going to")    A  what they could do
 *   V  going, taking, filing, speaking to, hiring      v  the same, said as done or being done by "I"
 *   P  suing, reporting                              w  the same with "I will" inside ("demandaré")
 *   J  a court, the justice system                   O  a consumer or regulatory body (o: "Deco" is also decoration;
 *      E: a Brazilian name that is a threat by itself)
 *   Q  a complaint, a lawsuit                        q  "processo", "demanda": also a process, demand
 *   B  "I am", before a verb                         R  legal measures
 *   L  a lawyer                                      C  what the lawyer does to the company
 *   T  you, this company                             t  somebody else ("my landlord")
 *   i  this, the case                                a  will end up in        e  "see you"
 *   N  negation                                      S  you, they (asked)
 *   Y  what a process or a demand is for
 *   Z  a neutral reason to name them                 M  mine                  d  small words
 *
 * The case is already with the lawyer, in Portuguese only: it is what installed companies caught.
 *   K  is looking at it, has taken it                U  handed over to        X  is with     H  is in the hands of
 */
import type { Lexicon } from "@/lib/ai/handoff/tagged-text";

/** "tá vendo", "está cuidando", "anda a par": any of the first with any of the second. */
const ON_IT = ["ta", "tah", "esta", "anda", "segue"].flatMap((is) =>
  `vendo olhando lendo analisando avaliando acompanhando estudando cuidando resolvendo tratando mexendo trabalhando ciente
   sabendo a_par por_dentro com_isso com_tudo com_o_caso com_esse_caso com_as_provas em_cima no_caso
   de_olho montando preparando`
    .split(/\s+/u)
    .map((doing) => `${is}_${doing}`),
);

const PORTUGUESE: Lexicon = {
  K: `${ON_IT.join(" ")} viu leu pegou assumiu recebeu entrou_no_caso entrou_nisso tem_tudo vai_cuidar vai_assumir vai_pegar`,
  U: "passei mandei entreguei encaminhei enviei repassei deixei levei mostrei coloquei botei joguei larguei contei relatei expliquei dei",
  X: `ta_com tah_com esta_com ficou_com fica_com vai_ficar_com segue_com foi_para foi_pra foi_pro agora_e_com
    daqui_pra_frente_e_com`,
  H: "na_mao_do nas_maos_do na_mao_da nas_maos_da na_mao_de nas_maos_de na_mesa_do na_mesa_da",
  W: `decidido_a decidida_a disposto_a disposta_a pronto_para pronta_para pronto_pra pronta_pra tenciono acabei_de acabo_de nao_vou_hesitar_em nao_hesitarei_em nao_hesito_em e_melhor_eu melhor_eu
    serei_obrigado_a serei_obrigada_a minha_familia_vai meu_marido_vai minha_esposa_vai minha_mulher_vai meu_pai_vai
    minha_mae_vai me_obriguem_a me_obriga_a me_obrigar_a me_obrigando_a querem_que_eu quer_que_eu faltava_eu
    estou_a_ponderar estou_a_pensar_em vou vamos irei iremos quero queremos pretendo pretendemos queria tenho_de
    tenho_que tenho_q teremos_de terei_de terei_que vou_ter_de vou_ter_que penso_em pensando_em devia deveria
    vontade_de resta_me so_me_resta obrigado_a obrigada_a prefiro ameaco decidi`,
  V: `pode_esperar podem_esperar esperem aguardem reportar comunicar relatar expor responder preparar preparando expondo procure chame acione contrate mandar
    botar jogar ver encaminhar levar ir recorrer entrar procurar buscar abrir apresentar fazer registar registrar
    formalizar meter por colocar mover avancar seguir acionar ajuizar escrever reclamar queixar queixar_me
    me_queixar participar chamar partir dar resolver pedir falar_com contactar contatar abrindo entrando
    apresentando registrando fazendo procurando acionando reclamando indo tomar tomarei tomaremos tomo adotar
    adotarei intentar instaurar enviar enviarei serao_tomadas ver_vos tomando adotando falar consultar contratar
    ligar conversar passar arranjar procurei falando`,
  v: `ponho entro faco acionei sigo falarei consultarei contratarei contactarei contatarei procurarei recorrerei apresentarei seguirei
    avancarei falei contratei contactei consultei contatei conversei abri apresentei fiz registei registrei
    formalizei entrei meti pus recorri denunciei reclamei escrevi levo apresento abro registo registro formalizo
    aciono recorro avanco meto vou_ja fui queixo_me queixei_me participei`,
  P: `denunciei processei processe denuncie processar denunciar prossessar prosessar processa_los processa_las processar_vos denunciar_vos`,
  w: `advogado_no_caso advogada_no_caso voces_no_pau vcs_no_pau isso_da_processo isto_da_processo isso_da_um_processo caso_de_justica caso_de_tribunal
    caso_de_policia processarei processaremos denunciarei denunciaremos acionarei_judicialmente processo_voces
    processo_vos denuncio_voces denuncio_vos atras_dos_meus_direitos buscar_meus_direitos buscar_os_meus_direitos
    fazer_valer_os_meus_direitos fazer_valer_meus_direitos exigir_os_meus_direitos denuncio`,
  J: `tribunal tribunais justica juizado juizados juiz juiza pequenas_causas julgado_de_paz julgados_de_paz
    esfera_judicial foro_judicial judicial judicialmente`,
  O: `entidade_reguladora entidades_reguladoras regulador autoridade autoridades consumidor_|_gov portal_da_queixa consumidor_gov livro_de_reclamacoes anatel asae anacom cnpd anpd
    policia gnr psp delegacia defesa_do_consumidor direcao_geral_do_consumidor banco_central`,
  o: "deco",
  Q: `entrar_com_uma_acao entrar_com_acao entrar_com_um_processo mover_uma_acao abrir_uma_acao queixa queixa_crime denuncia denuncias boletim_de_ocorrencia bo acao_contra uma_acao_na reclamacao_formal
    queixa_formal participacao_a participacao_na`,
  R: `medidas_legais medidas_judiciais providencias_legais providencias_judiciais vias_legais vias_judiciais
    via_judicial via_legal acao_judicial acoes_judiciais acao_legal acoes_legais processo_judicial meios_legais
    meios_judiciais providencias_cabiveis medidas_cabiveis medidas_legais_cabiveis notificacao_extrajudicial`,
  L: "advogado advogada advogados adivogado adevogado advogdo juridico departamento_juridico",
  C: `vai_ficar_a_saber vao_ficar_a_saber ficar_a_saber vai_ficar_sabendo ficar_sabendo saber_disto saber_disso mandou_avisar mandou_dizer aguardem_contato_do aguardem_contacto_do aguarde_contato_do fala_com fale_com falem_com carta_do carta_da tratar ta_sabendo esta_sabendo ja_ta_sabendo ja_esta_sabendo vai_saber sabe_de_tudo mandou_guardar mandou_juntar mandou_gravar
    noticias_do noticias_da noticias_dos ouvir_do ouvir_dos entrar_em_contato entrar_em_contacto entrar_em_ctt
    tratar_disto tratar_disso cuidar_disso notificar falar_com_voces entrara contactara contatara ligara tratara
    processara ja_sabe ja_foi_avisado foi_avisado foi_acionado esta_a_tratar esta_tratando esta_cuidando vai_adorar`,
  T: `voces vcs vc voce vos convosco essa_empresa esta_empresa a_empresa essa_loja esta_loja a_loja essa_porcaria
    empresa_de_voces a_vossa_empresa sua_empresa vossa_empresa loja_de_voces vossa_loja sua_loja a_vcs contra`,
  t: `ex patrao empregador vizinho vizinha senhorio inquilino inquilina marido esposa mulher irmao irma pai mae chefe
    seguradora construtora banco`,
  i: "isto isso caso assunto situacao coisa historia",
  a: `vem vai_virar virou vai_rolar resolve se_resolve vao vai voces_vao_ter_que voces_vao_ter_de vcs_vao_ter_que vai_acabar vai_parar vai_terminar
    vai_dar acaba termina segue seguira acabara terminara ira vai_seguir vai_ser_resolvido`,
  e: `se_haver_com ver_com falamos_em falamo_nos_em encontramo_nos_em falamos_no se_ver_com ver_se_com vemo_nos nos_vemos vejo_vos vejo_voces a_gente_se_ve encontramo_nos nos_encontramos
    te_vejo`,
  N: "nao n nem nunca jamais sem evitar",
  S: "pode podem consegue conseguem da_para poderia poderiam conseguiriam demora demoram tempo quando",
  Z: `quero_ser queria_ser vou_ser entrega_na entrega_no entregam_na entregam_no renovar passaporte documento documentos certidao fica aberto aberta horas entregar comprar voces_tem voces_teem
    informacao informacoes fotos foto video videos arquivos ficheiros contrato contratos assinar assinatura proposta
    minuta rever revisar analisar parecer escritura clausula clausulas antes nota reputacao selo avaliacao
    avaliacoes vi li trabalho trabalhar trabalha perto lado frente atras endereco horario estacionamento edificio
    predio atendem atende sistema software crm site funciona consulta divorcio heranca inventario concurso prova
    estagio curso aula cliente clientes buscar_um levantar entregar_um testemunha audiencia recomendam recomenda
    indicam preco desconto excelente otima boa bom reuniao`,
  M: "meu minha meus minhas nosso nossa nossos nossas",
  d: `maos se_preparem_que preparem_se_que se_prepare_que ai la te vos a_gente so somente se_explicar explicar se_nao a_nao_ser o a os as um uma de do da dos das no na nos nas em ao aos para
    pra pro com c pelo pela que me lhe se ja entao agora logo mesmo tambem e contra_a ate amanha hoje ainda
    diretamente direto formalmente imediatamente todos tudo por_isso eu nos_tambem ter ser estar reclamacao
    queixa_no competente uns esta essa este esse`,
  E: "procon proncon reclame_aqui reclameaqui reclame_aki ministerio_publico defensoria senacon orgao_regulador",
  A: "posso podemos poderia_ir da_vontade_de",
  B: "senao estou estamos to tou ja_estou estou_a estamos_a",
  q: "processo",
  Y: "seletivo compra devolucao troca inscricao matricula reembolso pagamento entrega envio producao",
};

const ENGLISH: Lexicon = {
  W: `prepared_to willing_to determined_to ready_to won't_hesitate_to will_not_hesitate_to wont_hesitate_to my_husband_will my_wife_will you're_forcing_me_to
    you_leave_me_no_choice_but_to i'll ill we'll i_will we_will i_am_going_to we_are_going_to i'm_going_to
    im_going_to we're_going_to gonna i_want_to we_want_to i_intend_to i'm_gonna i_shall i_have_to i'll_have_to
    i_might i_may i_should i'm_about_to i'm_thinking_of i_am_ready_to i'm_ready_to i'm_planning_to i_plan_to
    i'd_like_to i_would_like_to happy_to forced_to no_choice_but_to let_me i_need_to`,
  V: `preparing prepare take taking go going file filing report reporting bring bringing lodge lodging submit start
    pursue pursuing press pressing seek seeking make making raise raising end_up open opening escalate settle see
    contact contacting complain complaining call calling starting begin beginning initiate consider considering
    threaten threatening through use facing face expect commence resort_to talk speak consult hire get instruct
    speaking talking consulting hiring getting involve involving have hear pass passing hand handing ask asking`,
  v: `instructed hired engaged retained i_spoke i've_spoken i've_already_spoken i_have_spoken i_have_already_spoken
    i_talked i've_talked i_hired i've_hired we've_hired we_hired i_called i_filed i've_filed i_reported
    i've_reported i_already_filed i_have_filed i_file i've_already_filed we_filed we_have_filed i_contacted
    i've_contacted`,
  P: "sued sue suing prosecute prosecuting",
  w: `i_sue sue_you suing_you sue_your_company sue_your_business know_my_rights enforce_my_rights
    exercise_my_legal_rights`,
  J: "court courts small_claims small_claims_court courtroom tribunal judge",
  O: `consumer_agency consumer_council consumer_protection_agency regulator regulators authorities ombudsman trading_standards better_business_bureau bbb consumer_protection consumer_affairs
    attorney_general ftc fca police citizens_advice consumer_rights financial_ombudsman data_protection_authority
    ico action_fraud chargeback`,
  Q: `complaint_against formal_complaint official_complaint lawsuit lawsuits charges legal_complaint police_report a_claim_against
    legal_claim`,
  R: `legal_action legal_proceedings legal_steps litigation legal_measures legal_route legal_channels legal_means
    legal_recourse`,
  L: `lawyer lawyers attorney attorneys solicitor solicitors barrister layer_up lawyer_up legal_team legal_counsel
    legal_representative`,
  C: `letter_from hear_from hearing_from be_in_touch be_in_contact get_in_touch write writing deal dealing handle
    handling be_hearing send sending is_ready is_already has_been be_contacting be_writing reach_out touch`,
  T: `you your_company your_business your_store your_shop u ur_company this_company this_business this_shop this_store
    against`,
  t: `landlord employer boss neighbour neighbor ex husband wife ex-husband ex-wife bank insurer builder contractor`,
  i: "this it that matter case thing",
  a: `will will_end will_end_up ends_up is_going goes will_go is_going_to_end is_going_to_end_up going_to_end_up
    going_to_end headed heading is_headed will_be_settled`,
  e: "see_you see_u see_ya meet_you",
  N: "not never don't dont won't wont no without can't cannot didn't isn't avoid rather_not",
  S: "do_you can_you could_you when_will how_long are_you is",
  Z: `want_to_be want_to_become passport visa licence license certificate process closed opens hours contract contracts sign signing agreement
    review reviewing reviews before near next_to opposite parking tennis basketball squash badminton food volleyball
    address office firm clients client system software crm website app work works working job appointment recommend
    discount price rating booking book schedule jury witness hearing exam course school studying divorce property
    house deed will_and_testament birthday dinner meeting terms policy`,
  M: "my our mine",
  d: `complaint only a an the to with of for in at and from by about all also then now today tomorrow straight directly over up
    them it's my_own right away on just been already be some immediately if necessary proper via me us`,
  A: "i_can i_could we_can we_could",
  B: "i'm i_am we_are we're i'll_be we'll_be i_will_be we_will_be",
};

const SPANISH: Lexicon = {
  W: `dispuesto_a dispuesta_a listo_para lista_para no_dudare_en no_voy_a_dudar_en no_dudaremos_en me_obligan_a mi_familia_va_a mi_esposo_va_a mi_esposa_va_a
    sere_obligado_a voy_a vamos_a ire iremos quiero queremos pienso pensamos tengo_que tendre_que tendremos_que debo
    deberia voy vamos pretendo ganas_de me_vere_obligado_a me_vere_obligada_a obligado_a obligada_a pensando_en
    decidido_a tenemos_que`,
  V: `arreglar resolver informar exponer preparando preparar llevar llevarlos llevarles ir acudir recurrir poner
    ponerles presentar presentarles interponer hacer levantar meter abrir iniciar acusar entablar ponerlos escribir
    quejarme quejar reclamar poniendo presentando acudiendo iniciando interponiendo ver llamar solicitar pedir
    denunciar_en tomar tomare tomaremos iniciare emprender emprendere ejercer ejercere recurrire enviar enviare
    mandar tomando voy_por por_la seguir proceder procedere hablar consultar contratar contactar buscar pasar
    hablando consultarlo hablarlo`,
  v: `hablare contratare consultare contactare buscare llamare sigo acabo_de hable contrate llame contacte consulte
    puse presente interpuse levante acudi inicie pongo presento interpongo levanto acudo inicio llevo fui acudire
    presentare pondre interpondre llevare metere levantare llevaremos presentaremos pondremos acudiremos iniciaremos`,
  P: `demandar demandarlos demandarles demandarlo demandarte demandaros denunciar denunciarlos denunciarles
    denunciaros querellar querellarme`,
  w: `demando denuncio demandare demandaremos denunciare denunciaremos los_demando los_denuncio les_demando les_denuncio os_demando
    os_denuncio te_demando te_denuncio los_demandare los_denunciare hacer_valer_mis_derechos defender_mis_derechos
    exigir_mis_derechos los_demandamos los_denunciamos`,
  J: "juicio tribunal tribunales juzgado juzgados corte justicia judicialmente via_judicial los_tribunales juez",
  O: `ente_regulador autoridad autoridades ocu asociacion_de_consumidores profeco indecopi sernac consumo omic facua condusef
    defensa_del_consumidor defensoria_del_consumidor proteccion_al_consumidor superintendencia
    libro_de_reclamaciones hoja_de_reclamaciones hojas_de_reclamaciones hojas_de_reclamacion policia fiscalia
    oficina_del_consumidor ministerio_publico defensoria procuraduria`,
  Q: "denuncia queja_formal reclamacion_formal querella demanda_judicial pleito",
  R: `acciones_legales medidas_legales accion_legal vias_legales via_legal acciones_judiciales medidas_judiciales
    proceso_judicial burofax`,
  L: "abogado abogada abogados abogadas licenciado_legal departamento_legal departamento_juridico equipo_legal",
  C: `carta_de noticias_de saber_de sabran_de noticias_del contactara contactaran contactarlos contactarles llamara
    llamarlos comunicar comunicara pondra_en_contacto poner_en_contacto se_pondra enviara demandara
    hablar_con_ustedes encargara encargar encargarse tratar notificar notificara ya_esta escribira va_a_adorar`,
  T: `ustedes usted uds ud vosotros vuestra_empresa su_empresa esta_empresa esta_tienda la_empresa su_tienda la_tienda
    vuestra_tienda contra los les os`,
  t: "ex casero vecino vecina jefe marido esposa esposo mujer hermano banco aseguradora empleador constructora",
  i: "esto eso caso asunto tema",
  a: `se_resuelve se_resolvera van va va_a_acabar va_a_terminar termina acaba terminara acabara ira va_a_ir
    va_a_llegar va_a_parar`,
  e: "vera_con veran_con nos_vemos nos_veremos los_veo les_veo os_veo nos_encontraremos te_veo los_vere",
  N: "no nunca jamas ni sin tampoco evitar",
  S: "puede pueden podrian cuando hay tienen",
  Z: `quiero_ser quiere_ser renovar pasaporte documento documentos certificado abre abierto horas contrato contratos firmar firma propuesta
    revisar revise antes cerca lado frente direccion horario estacionamiento parking futbol medico despacho bufete
    clientes cliente sistema software crm trabajo trabaja trabajar recomiendan descuento descuentos divorcio
    herencia testigo audiencia curso examen precio bueno excelente resena resenas opiniones reunion electronica
    electricidad`,
  M: "mi mis nuestro nuestra nuestros nuestras",
  d: `denuncia_en reclamacion queja solo el la un una unos unas a al de del en con por para que me se ya entonces ahora mismo tambien y si hoy
    manana directamente todo esta este formalmente inmediatamente yo ante hasta lo le`,
  A: "puedo podria podemos",
  B: "estoy estamos",
  q: "demanda",
  Y: "producto productos compra devolucion mercado",
};

const FRENCH: Lexicon = {
  W: `decide_a decidee_a pret_a prete_a on_va viens_de n_hesiterai_pas_a n_hesiterons_pas_a m_obligez_a mon_mari_va ma_femme_va vais allons veux voulons
    compte comptons dois devrai pense pensons suis_pret_a suis_prete_a voudrais souhaite vais_devoir oblige_de
    obligee_de serai_oblige_de serai_obligee_de irai irons vous_allez_voir`,
  V: `regler informer exposer preparer porter aller deposer saisir faire engager intenter entamer lancer signaler
    attaquer trainer amener contacter traduire recourir passer me_plaindre plaindre reclamer ecrire appeler alerter
    assigner prevenir engagerons entamerai intenterai prendre envoyer envoie enverrai recevrez vais_passer_par
    envisage attendez_vous_a passer_par prendrons parler consulter voir demander mandater faire_appel_a`,
  v: `ai_deja_pris ai_deja_mandate parlerai contacterai consulterai appellerai prendrai engagerai ai_contacte ai_consulte ai_parle ai_pris
    ai_mandate ai_deja_contacte ai_deja_consulte porte portons depose deposons saisis saisissons ai_porte ai_depose
    ai_saisi engage signale contacte appelle porterai deposerai saisirai signalerai saisirons porterons deposerons
    avons_porte avons_depose`,
  P: "poursuivre attaquer_en_justice poursuivre_en_justice",
  w: `poursuivrai poursuivrons attaquerai attaquerons assignerai porte_plainte porterai_plainte porterons_plainte
    attaque_en_justice faire_valoir_mes_droits defendre_mes_droits denoncerai`,
  J: "tribunal tribunaux justice proces juge prud'hommes prudhommes au_tribunal conciliateur_de_justice",
  O: `autorite autorites dgccrf repression_des_fraudes que_choisir ufc 60_millions signalconso signal_conso
    association_de_consommateurs mediateur mediateur_de_la_consommation cnil police gendarmerie
    direction_des_fraudes`,
  Q: "plainte reclamation_officielle reclamation_formelle main_courante",
  R: `poursuites_judiciaires poursuites action_en_justice actions_en_justice mise_en_demeure voie_judiciaire
    voies_legales voies_judiciaires voie_legale procedure_judiciaire procedure actions_legales mesures_legales
    action_legale recours_juridique`,
  L: "avocat avocate avocats avocates service_juridique conseil_juridique",
  C: `lettre_de courrier_de nouvelles_de parler_de contactera vous_contactera vous_contacter va_vous_contacter
    prendra_contact prendre_contact appellera ecrira vous_ecrira enverra s_occupera poursuivra occupera est_deja
    vous_ecrire vous_appeler occuper va_adorer`,
  T: "vous votre_entreprise votre_societe votre_boutique cette_entreprise cette_societe contre votre_magasin",
  t: "ex patron employeur voisin voisine proprietaire mari femme banque assureur bailleur",
  i: "ca cela ceci affaire dossier histoire",
  a: "se_regle va va_finir finira va_se_terminer se_terminera ira se_reglera va_se_regler va_aller finit",
  e: "avoir_affaire_a aurez_affaire_a on_se_voit on_se_verra rendez_vous on_se_retrouve nous_nous_verrons on_se_retrouvera a_bientot",
  N: "ne n pas jamais sans ni eviter",
  S: "pouvez_vous avez_vous quand combien est_ce_que",
  Z: `veux_etre veux_devenir devenir renouveler passeport document documents carte ouvert ferme heures papier attestation contrat contrats signer
    signature relire relise avant pres cote face adresse horaires parking salade mur murs muree huile toast
    crevettes cabinet clients client logiciel crm site travaille travailler travail reduction remise prix divorce
    succession heritage temoin audience etudes recommandez avis excellent kilo kilos recette bio guacamole tomate
    tomates citron legumes fruits fromage menu sandwich`,
  M: "mon ma mes notre nos",
  d: `bien seulement devant je j on nous le la les l un une de d du des a au aux en et avec chez pour que qu me m y tout
    alors maintenant donc aussi meme directement immediatement aujourd'hui demain deja aupres formellement si par
    etre`,
  A: "peux pourrais pouvons",
  B: "suis_en_train_de suis",
};

/** The lexicons in the order the rules expect: Portuguese first. */
export const LEGAL_LANGUAGES: readonly Lexicon[] = [PORTUGUESE, ENGLISH, SPANISH, FRENCH];
/** Without one of these the message has no legal wording. */
export const LEGAL_CLASSES = "PwJOoEQqRL";
