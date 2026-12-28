/**
 * The request for a person in Chinese.
 *
 * There are no spaces, so the text is cut by the longest known word, each word becomes one class
 * and the rules read the classes, as in `person-request.ts`. "人工" is the hard word: it means a
 * human agent, and also labour, manual or artificial, so it counts as a person only when it closes
 * the clause or something a person does comes next (`TAIL`).
 *
 * Classes: W want, please  w "I want"  A can, how  C with, look for, get in touch  T pass on, switch to, call over
 *          c talk, reply  k call me, write to me  P somebody who attends  R somebody in charge  Q somebody
 *          B a machine  N refuse  E there is  s I  m to me  Y yours, a, one  f small words
 *          e end-of-sentence particle  x anything else
 */

/** Traditional characters these words use, so that one list serves both scripts. */
const TRADITIONAL = "轉請給幫經負責話說談講個們務聯繫與沒無別師協會員電嗎麼問題點為這還對來過讓實應覆複鍵選號數動訊您換誰裡裏現馬達領導專業顧門處溝線連錄舊夠謝臺訴訟賠償舉報費產際證險區廳權誠騙黃買賣護議訂單";
const SIMPLIFIED = "转请给帮经负责话说谈讲个们务联系与没无别师协会员电吗么问题点为这还对来过让实应复复键选号数动讯您换谁里里现马达领导专业顾门处沟线连录旧够谢台诉讼赔偿举报费产际证险区厅权诚骗黄买卖护议订单";
const TO_SIMPLIFIED: ReadonlyMap<string, string> = new Map([...TRADITIONAL].map((char, i) => [char, [...SIMPLIFIED][i]!]));

const HAN = /\p{Script=Han}/u;
/** Same length out as in: positions stay valid. */
export const simplify = (text: string) => text.replace(/\p{Script=Han}/gu, (char) => TO_SIMPLIFIED.get(char) ?? char);

/** The last words of P are what the keyboard offers for the same sound. */
const WORDS: Readonly<Record<string, string>> = {
  W: "要 想 想要 需要 希望 请 麻烦 麻烦你 帮我 帮忙 帮 给我 替我 把 把我 必须 得 要求 申请 必需 急需 求 务必 直接 请帮我 劳烦 拜托",
  w: "我要 我想 我想要 我需要 我只要 我就要 我就想 我只想 我希望 我必须 我得 我们要 我们想 我们需要 俺要 咱要 本人要",
  A: "可以 能 能不能 能否 可否 可不可以 怎么 如何 怎样 怎么样 才能 是否 不能 不可以 没法 无法 没办法 哪里 在哪 在哪里 能够 该怎么 咋 让 让我 能让 什么时候 啥时候 何时",
  C: "跟 和 与 同 找 找到 联系 联系到 联系上 联络 对接 见 问 问问 咨询 找不到 联系不上 联系不到 接触 由",
  T: "转 转接 转到 转给 转为 转成 转去 转至 转不了 转不到 接 接通 接入 接到 接给 换成 换到 切换 切换到 切换成 切到 切 换 叫 喊 呼叫 召唤 连接 连线 安排 派",
  c: "聊 聊聊 聊天 聊一下 谈 谈谈 谈一下 说 说话 说说 说一下 讲 讲话 讲讲 沟通 沟通一下 对话 交流 通话 通个话 通电话 回复 回答 解答 接待 服务 处理 解决 打电话 打个电话 回电 回电话 回个电话 来电 接听 介入 协助 帮助",
  k: "给我打电话 给我打个电话 给我回电话 给我回个电话 给我回电 给我来电话 给我来个电话 给我回复 给我回个话 打给我 打电话给我 联系我 回复我 回我 跟我联系 和我联系 与我联系",
  P: "人工 人工客服 真人客服 人工服务 人工坐席 人工座席 人工台 人工客服人员 真人 活人 真人服务 客服 客服人员 客服专员 客服代表 在线客服 工作人员 专员 顾问 坐席 座席 售后 售后人员 业务员 接线员 店员 服务员 销售 销售人员 销售员 推销员 营业员 技术员 技术人员 专人 同事 真人的电话 销售部 客服部 售后部 技术部 财务部 人类 克服 课服 人公 人功 人供 可服 人工可服 人工克服 人工客户 人工客付 人工客福 人工客复 人工客负 人工客符 人工客浮 人工客府 人工客fu 人工kf",
  R: "经理 主管 老板 店长 领导 上级 负责人 主任 总监 管事的 老总 店主",
  Q: "人 有人 个人 真的人 人员",
  B: "机器人 机器 智能客服 智能助手 自动回复 AI ai 智能 虚拟客服 系统 语音",
  N: "不 不要 不用 不想 不需要 不必 别 无需 无须 没必要 没有必要 没说 没让 没要 没叫 勿 甭 不是要 不想要 不打算 不愿意 不希望 不准备 用不着 不肯 拒绝 不再需要 没有要求 没要求 没有让 没有想 没有说",
  E: "有 有没有 没有 是不是有",
  s: "我 俺 咱 咱们 我们 本人",
  M: "我的 我们的 我老 咱们的 自己的 我公司 我司",
  Y: "你们 你们的 您们 贵公司 贵司 你 您 你的 您的 这边 那边 一个 一位 一名 个 位 名 某个 某位 随便 任何 店里 公司 的 那个 这个",
  f: "现在 马上 立刻 立即 赶快 赶紧 快 快点 尽快 先 再 又 还 还是 就 也 真的 都 吧 一下 下 到 给 直接 今天 已经 只 只想 只要 一直 真正 好 您好 你好 谢谢 谢谢你 多谢 急 线上 在线 说真的 好吗 行吗 行不行 了 来 过来 出来 出面 啊 呀 呢 嘛 啦 哦 喔 亲 哈 才",
  e: "吗 么 在吗 在不在 在么 呗",
  x: "经理岗位 经理职位 客服岗位 客服工作 客服电话 客服系统 客服软件 客服时间 人工智能 人工费 人工费用 人工成本 人工审核 人工湖 人工草坪 人工制作 销售额 销售量 人工修改 人工安装 人工搬运 人工授精 人工呼吸 真人实拍 真人照 真人图 真人秀 老板娘 顾问费 服务员工",
};
/** The words by their first character, longest first. */
const WORDS_BY_CHAR: ReadonlyMap<string, readonly (readonly [word: string, letter: string])[]> = (() => {
  const byChar = new Map<string, [string, string][]>();
  for (const [letter, list] of Object.entries(WORDS)) {
    for (const word of list.split(" ")) byChar.set(word[0]!, [...(byChar.get(word[0]!) ?? []), [word, letter]]);
  }
  for (const words of byChar.values()) words.sort(([a], [b]) => b.length - a.length);
  return byChar;
})();

const WITH_ME = /^(?:跟|和|与|同)(?:我|咱|俺)/u;

function markOf(char: string): string {
  if (char === "?" || char === "\uff1f") return "?";
  if (char === "," || char === "\uff0c" || char === "\u3001") return ",";
  return char === " " ? "" : "|";
}

function classify(text: string): string {
  let classes = "";
  for (let at = 0; at < text.length; ) {
    const char = text[at]!;
    const [word, letter] = WORDS_BY_CHAR.get(char)?.find(([known]) => text.startsWith(known, at)) ?? [char, ""];
    if (letter !== "" && letter !== "k" && WITH_ME.test(text.slice(at, at + 2))) {
      classes += "m";
      at += 2;
      continue;
    } else if (letter !== "") {
      classes += letter;
    } else {
      classes += HAN.test(char) || /[a-z0-9]/u.test(char) ? "x" : markOf(char);
    }
    at += word.length;
  }
  return classes;
}

const GAP = "[WwAfsYTCEm]";
/** What may follow somebody in charge or a department when they are being asked for. */
const TAIL = "(?=[fYe]{0,4}(?:$|[|?,])|[fYsm]{0,4}[cCTWwA]|[fYe]{0,3}[PRQ])";
const START = "(?:^|(?<=[|?,]))[fsYWw]{0,4}";

const RULES: readonly RegExp[] = [
  // 我要跟真人聊, 可以转人工吗, 怎么联系客服
  `[WwA]${GAP}{0,5}[TC][fYTCsm]{0,4}P${TAIL}`,
  `[WwA]${GAP}{0,5}[TC][fYTCsm]{0,4}R${TAIL}`,
  // 找人工, 叫你们经理来, 转接人工
  `${START}[TC][fYTC]{0,4}[PR]${TAIL}`,
  // 我要人工, 需要客服; 安装需要人工 is about labour
  `(?:(?<!x)W|w)[fYsWw]{0,3}P[fYe]{0,4}(?=$|[|?,]|c)`,
  // 有真人吗, 有没有人工客服
  `E[fY]{0,2}P[fY]{0,2}(?:e|(?=[?]|$)|[WAf]{0,3}[CmWw]{0,2}s?m?c)`,
  // 让真人回复我, 让经理联系我, 安排专员给我打电话
  `[TWwA][fYWwATs]{0,4}[PRQ][fWA]{0,2}(?:k|m[fY]{0,2}[cC]|[cC][fY]{0,2}s)`,
  // 让主管来接, 有人能帮我处理吗, 真人客服在哪里
  `[TWwA][fYWwATs]{0,4}[PR][fWA]{0,3}[Tc](?=[f]{0,2}(?:$|[|?,]))`,
  `(?:^|(?<=[|?,]))[fY]{0,3}Q[fA]{0,2}W[f]{0,2}c[f]{0,2}e`,
  `P[fY]{0,2}A(?=[fe]{0,2}(?:$|[|?,]))`,
  // 告诉你们老板我要跟他谈
  `R[f]{0,2}w[fY]{0,2}Cx?c`,
  // 把这个对话转给你的同事, 我需要一个真人的电话
  `W[fYc]{0,4}T[fY]{0,3}P`,
  // 有人吗
  `(?:^|(?<=[|?,]))[fY]{0,3}Qe`,
  // 给我找个人, 有真人可以帮我吗
  `W[fY]{0,2}[TC][fY]{0,2}Q[c]?[fYe]{0,3}(?=$|[|?,])`,
  `E[fY]{0,2}[PQ][fY]{0,2}A[f]{0,2}W`,
  // 叫个人来处理, 我想跟人说话
  `T[fY]{0,2}Q[f]{0,2}c`,
  `w[fY]{0,2}C[fY]{0,2}Q[cC]`,
  // 我需要跟你们财务的人谈
  `[wWA][fY]{0,2}C[fYx]{0,5}YQ[f]{0,2}c`,
  // 换个人来
  `${START}T[fY]{0,2}Q[f]{0,2}(?=$|[|?,])`,
  // 找个人跟我聊
  `[TC][fY]{0,2}Q[fWA]{0,2}(?:k|m[fY]{0,2}c)`,
  // 人工, 谢谢
  `^[f,|]{0,3}P[fe,|?]{0,4}$`,
  `^(?:[f]{0,2}P[f]{0,2}){2,}[e,|?]{0,3}$`,
].map((source) => new RegExp(source, "gu"));

/** Right before the request, small words aside: 不用帮我转, 没说要转. "不用了我要人工" starts over at 我. */
const REFUSED = /N[fYWAT]{0,4}$/u;
const LOOK_BACK = 8;
/** Nobody answers to a lone "客服" or "销售": only the words that mean a human agent do. */
const ONLY_THE_SERVICE = /^\W*(?:人工|真人)/u;
const NAMES_A_PERSON = new RegExp((WORDS.P + " " + WORDS.R + " " + WORDS.Q).split(" ").sort((a, b) => a.length - b.length).join("|"), "u");

/** The customer speaks of themself, which a menu label never does. */
const OWN_VOICE = /[我俺咱]/u;

/** "如有紧急情况，请联系经理": advice to whoever reads it, unless they also speak of themself. */
const ADVICE = /(?:如果?|若是?)(?:有|遇到?|需要?|紧急)[^。！？!?\n]{0,16}(?:联系|咨询|致电|拨打)(?!你们)/u;

export function asksForPersonInChinese(normalized: string, onlyInOwnVoice = false): boolean {
  if (!HAN.test(normalized)) return false;
  const text = simplify(normalized);
  if (!NAMES_A_PERSON.test(text)) return false;
  if (!OWN_VOICE.test(text) && (onlyInOwnVoice || ADVICE.test(text))) return false;
  const classes = classify(text);
  return RULES.some((rule, index) => {
    if (index >= RULES.length - 2 && !ONLY_THE_SERVICE.test(text)) return false;
    rule.lastIndex = 0;
    for (let match = rule.exec(classes); match !== null; match = rule.exec(classes)) {
      const before = classes.slice(Math.max(0, match.index - LOOK_BACK), match.index);
      if (!REFUSED.test(before)) return true;
      rule.lastIndex = match.index + 1;
    }
    return false;
  });
}
