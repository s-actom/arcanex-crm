/**
 * Does the customer threaten the company with legal action?
 *
 * Naming a lawyer, a court or a profession is not a threat. It takes an intention: what the
 * customer will do or has done ("vou processar", "I filed a formal complaint"), or where the
 * matter will end ("isto vai para tribunal"). Same method as `person-request.ts`: words become
 * classes and short rules read the classes.
 */
import { LEGAL_CLASSES, LEGAL_LANGUAGES } from "@/lib/ai/handoff/legal-lexicon";
import { simplify } from "@/lib/ai/handoff/person-request-chinese";
import { createTagger, normalizeForMatch, splitWords } from "@/lib/ai/handoff/tagged-text";

const tagWords = createTagger(LEGAL_LANGUAGES, { forgiven: "", anchors: LEGAL_CLASSES, realWords: "" });

const GAP = "[dMTiVv]";
/** The rest of the clause gives an ordinary reason: "vou falar com o meu advogado antes de assinar". */
const NOT_NEUTRAL = "(?!d{0,2}Y)(?![^|?,]{0,10}Z)";
/** Asking is not telling: "meu advogado já viu isso?" is what a client of a law office writes. */
const TOLD = `${NOT_NEUTRAL}(?![^|?,]{0,10}\\?)`;
const RULES = [
  // "vou processar vocês", "I'm suing you"; not "my landlord"
  `[WB]${GAP}{0,4}P(?![dM]{0,3}[tZ])`,
  "P[d]{0,2}T",
  "w",
  // "vou levar isto a tribunal", "voy a poner una denuncia", "je saisis la DGCCRF"
  `(?:[WAB]${GAP}{0,6}V|v)[dMTio]{0,6}[JQqOEL]${NOT_NEUTRAL}`,
  `W[dM]{0,4}[JQOER]${NOT_NEUTRAL}`,
  // Any verb will do before a body that takes complaints: "vou expor o caso à ASAE"
  `[WB][dMTiV]{0,3}x[dMTiVx]{0,5}[QOE]${NOT_NEUTRAL}`,
  `(?:[WA]${GAP}{0,3}|v)[dT]{0,2}o(?!d)`,
  // "tomaremos medidas legales"
  `[Vv][dMTi]{0,4}R${NOT_NEUTRAL}`,
  // "isto vai para tribunal", "vocês vão responder na justiça", "vemo-nos em tribunal"
  `(?:[iT]|(?<=^|[|,?]))[dM]{0,2}a[dVT]{0,4}[JQqOER]${NOT_NEUTRAL}`,
  "e[dMZ]{0,4}J",
  // "a justiça vai resolver isso"
  "J[d]{0,2}a[dV]",
  // "já vi que só o procon resolve"
  `(?<!Z[^|?,]{0,12})E${NOT_NEUTRAL}`,
  // "my lawyer will contact you", "you will hear from my lawyer"
  `ML[dSaWBxi]{0,3}[VCPaQqRJ]${NOT_NEUTRAL}`,
  "Cd?ML",
  // "a DECO vai ficar a saber disto"
  "[OoE][dT]{0,2}C",
  // The case is with the lawyer: "advogado meu já tá vendo isso", "já passei pro meu advogado", "tá na mão do advogado"
  `(?:ML|LM)d{0,3}(?:[KC]|a[dV])${TOLD}`,
  `Ld{0,2}(?:Kd?i|C)${TOLD}`,
  `U[dMTix]{0,4}ML${TOLD}`,
  `(?<!Z[^|?,]{0,12})(?:Hd?M?|Xd{0,2}M|(?<=^|[|,?di])Xd{0,2})L${TOLD}`,
  // "vocês vão receber uma notificação do meu advogado"
  `T[ad][dVx]{0,6}ML${NOT_NEUTRAL}`,
].map((source) => new RegExp(source, "gu"));

/** "não vou processar", "I don't want to sue": small words only between the negation and the act. */
const REFUSED = /N[dMWTV]{0,5}$/u;
const LOOK_BACK = 7;
function threatens(tags: string): boolean {
  return RULES.some((rule) => {
    rule.lastIndex = 0;
    for (let match = rule.exec(tags); match !== null; match = rule.exec(tags)) {
      if (!REFUSED.test(tags.slice(Math.max(0, match.index - LOOK_BACK), match.index))) return true;
      rule.lastIndex = match.index + 1;
    }
    return false;
  });
}

/** Turkish carries the intention in the ending: -eceğim, -eceğiz, -iyorum, -erim. */
const TR_WILL =
  "(?:y?[ae]c[ae](?:gim|giz|m)|[iu]yor(?:um|uz)|[ae]r[iu][mz]|[iu]r[iu][mz]|m[ae][mk] (?:ist(?!em)|zorunda|uzere)[a-z]{0,8}|[ae]y[iu]m)";
const TR_GAP = "[^|.!?\\n]{0,30}";
const NO_CONTRACT = "(?![^.!?\\n]{0,30}(?:sozlesme|kontrat|imza))(?<!(?:sozlesme|kontrat|imza)[^.!?\\n]{0,30})";
const TURKISH = [
  `\\bdava(?:yi|ya)? (?:ac|ed|et)${TR_WILL}`,
  `\\bmahkemeye (?:ver|git|gid|basvur|tasi|cik)${TR_WILL}(?![^.!?\\n]{0,30}(?:randevu|yarin|tanik))`,
  "\\bmahkemede (?:gorus|bulus|hesap|bit|son)",
  `\\bsikayet (?:ed|et|yaz|bulun)${TR_WILL}`,
  `\\b(?:tuketici (?:hakem|haklari|mahkeme)|hakem heyet|savcilig|sikayetvar|cimer|suc duyurusu|polis[ei])${TR_GAP}(?:basvur|git|gid|yaz|bulun|ver|bildir|ed|et|ilet|ara)${TR_WILL}`,
  `\\bavukat(?:im|imiz)(?:la|a|i)? (?:gorus|danis|konus|ara?|basvur|ilet|ver)${TR_WILL}${NO_CONTRACT}`,
  "\\bavukat(?:im|imiz) (?:siz|size|sizi|sizinle|firmaniz)[^.!?\\n]{0,30}(?:[ae]c[ae]k|iyor|[ae]r|ir)\\b",
  `\\bavukat(?:im|imiz)${TR_GAP}(?:geregini|ilgilen|halled|takip|islem|dava)`,
  `\\bavukat (?:tut|ayarla)${TR_WILL}`,
  `\\b(?:yasal|hukuki)${TR_GAP}(?:basvur|baslat|kullan|ara|al|git|gid)${TR_WILL}`,
].map((source) => new RegExp(source, "u"));

const ZH_WILL = "(?:要|会|去|就|得|将|只能|只好|准备|打算|已经?|正在)去?";
const ZH_BODY = "(?:消费者协会|消协|12315|工商局|市场监管局?|监管部门|消保委|黑猫)";
/** A lawyer reading a contract is ordinary work. */
const ZH_NO_CONTRACT = "(?!.{0,8}(?:合同|协议|文件|条款))(?<!(?:合同|协议|条款).{0,6})";
const CHINESE = new RegExp(
  `(?<!(?:不|没|别|不想|不要|不会|不打算|没想)(?:去|再|要|用)?)(?:${[
    // 报告, 警告 and 告诉 are other words
    "(?<![报警广公劝转忠])告(?:你|贵)",
    "起诉",
    `${ZH_WILL}(?:法院)?告(?![诉知])`,
    "法(?:院|庭)上?见|上法院|打官司|传票|律师函(?!模板|格式|范本|样本)|走(?:法律|司法)(?:程序|途径)|(?:通过|采取|拿起)法律|法律(?:责任|手段|途径)",
    `我的?律师(?:会|将|要)?(?:联系|找|跟|和|给|处理)(?!我)${ZH_NO_CONTRACT}`,
    `${ZH_WILL}(?:找|请|联系|咨询)[个位]?(?:我的?)?律师${ZH_NO_CONTRACT}`,
    `${ZH_BODY}.{0,4}(?:投诉|举报|见|告)|(?:投诉|举报|告|找|打|联系|去).{0,4}${ZH_BODY}`,
    `${ZH_WILL}(?:投诉|举报|曝光)(?:你|贵)|(?:我(?:要|会|就|马上)?|就)报警`,
  ].join("|")})`,
  "u",
);

export function threatensLegalAction(text: string): boolean {
  const normalized = normalizeForMatch(text);
  if (TURKISH.some((pattern) => pattern.test(normalized)) || CHINESE.test(simplify(normalized))) return true;
  return tagWords(splitWords(normalized)).some((message) => message !== null && threatens(message.tags));
}
