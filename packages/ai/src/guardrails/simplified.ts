import type { GuardrailFinding } from './types.js';

// Guardrail 4 (ARCHITECTURE §9, EVALS A10): zh-TW output must not contain simplified characters.
// The list holds only simplified-only forms (characters that do not occur in Traditional Chinese text),
// so ordinary Traditional text never trips it. 后, 里, 干, 台, 只, 面 and similar shared forms are left out.

const SIMPLIFIED_ONLY =
  '这们个时说对会为国来发动实现线页导产业务报数简设计应该让与从进还过关开无点击键户号网络视频图级优载传输测试订阅团队选项编辑删齐类帮节约统钱购买卖销营运维护档录记间题问认证变换转标见观览态广场则层确归样张门车东乐书长马鸟鱼龙边远际欢协议资讯讨论释' +
  '经济师写读杂单两岁吗库专办处备签热须将尽惯规频错误紧储块盘构组织结联总润';

// Every entry is a single BMP character, so code-point iteration is exact here.
const SIMPLIFIED_SET = new Set(Array.from(SIMPLIFIED_ONLY));

/** Each distinct simplified character found, in order of appearance. */
export function findSimplifiedChinese(text: string): GuardrailFinding[] {
  const found: string[] = [];
  for (const char of text) {
    if (SIMPLIFIED_SET.has(char) && !found.includes(char)) {
      found.push(char);
    }
  }
  return found.map((char) => ({ rule: 4, reason: 'simplified_chinese', text: char }));
}
