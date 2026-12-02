/** Offline pronunciation keys for the titles and folders in the local index. */
import Pinyin from 'tiny-pinyin';

const syllables = new Map();
const phrases = new Map([
  ['重庆', ['chong', 'qing']], ['重慶', ['chong', 'qing']],
  ['银行', ['yin', 'hang']], ['銀行', ['yin', 'hang']],
  ['行业', ['hang', 'ye']], ['行業', ['hang', 'ye']],
  ['音乐', ['yin', 'yue']], ['音樂', ['yin', 'yue']],
  ['长安', ['chang', 'an']], ['長安', ['chang', 'an']],
]);

export function pinyinKeys(text) {
  if (!Pinyin.isSupported() || !/\p{Script=Han}/u.test(text)) return null;
  const parts = [];
  const initials = [];
  for (let offset = 0; offset < text.length;) {
    const pair = text.slice(offset, offset + 2);
    const phrase = phrases.get(pair);
    if (phrase) {
      parts.push(...phrase);
      initials.push(...phrase.map(part => part[0]));
      offset += pair.length;
      continue;
    }
    const char = String.fromCodePoint(text.codePointAt(offset));
    offset += char.length;
    if (/[a-z0-9]/i.test(char)) {
      parts.push(char.toLowerCase());
      initials.push(char.toLowerCase());
    } else if (/\p{Script=Han}/u.test(char)) {
      if (!syllables.has(char)) syllables.set(char, Pinyin.convertToPinyin(char, '', true).replaceAll('ü', 'v'));
      const syllable = syllables.get(char);
      parts.push(syllable);
      initials.push(syllable[0]);
    }
  }
  return { full: parts.join(''), initials: initials.join('') };
}
