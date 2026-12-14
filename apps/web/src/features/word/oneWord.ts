/** One word of letters or Chinese characters: what 一词概览, 包含词 and 指定词 take. */
export const isOneWord = (x: string) => /^\p{L}+$/u.test(x.trim());
export const ONE_WORD = "只能填一个词，不含数字和标点";
