import type { ExtractedEvent } from '@agent/shared';
import type { Extraction } from './extract.js';
import { findInstruments } from './instruments.js';
import { normalize } from './normalize.js';
import { extractWithRules } from './rules.js';

/**
 * Makes spoken Urdu, Hindi and English readable for the English rules: trading words and numbers are replaced,
 * everything else in another script is left out. It works word by word and does not translate sentences, so what
 * comes from speech is always shown to a person together with the original words.
 */
const WORDS: [english: string, spoken: string][] = [
  ['stop loss', 'اسٹاپ لاس|سٹاپ لاس|اسٹاپ لوس|سٹاپ لوس|ایس ایل|स्टॉप लॉस|स्टाप लॉस|स्टॉपलॉस|स्टॉप लोस|एसएल|एस एल'],
  ['take profit', 'ٹیک پرافٹ|ٹی پی|टेक प्रॉफिट|टीपी|टी पी'],
  ['break even', 'بریک ایون|بریک ایوین|ब्रेक ईवन|ब्रेक इवन|ब्रेकइवन'],
  ['retest', 'ری ٹیسٹ|ریٹیسٹ|रीटेस्ट|री टेस्ट'],
  ['close', 'بند کر دو|بند کر دیں|بند کرو|بند کریں|بند کر لو|کلوز|बंद कर दो|बंद कर दें|बंद करो|बंद करें|बंद कर लो|क्लोज|क्लोज़|band kar do|band karo|band karen|band kar dein'],
  ['active', 'ایکٹو|ایکٹیو|ایکٹیویٹ|एक्टिव|एक्टिवेट'], ['closing', 'کلوزنگ|क्लोजिंग|क्लोज़िंग'],
  ['bitcoin', 'بٹ کوائن|بٹکوائن|بی ٹی سی|बिटकॉइन|बिट कॉइन|बिटकॉयन|बीटीसी|बी टी सी'],
  ['gold', 'گولڈ|سونا|سونے|गोल्ड|सोना|सोने'], ['silver', 'سلور|چاندی|सिल्वर|चांदी'], ['nasdaq', 'نیسڈیک|نیزڈیک|नैस्डैक|नैसडैक'],
  ['buy', 'بائے|بائی|بائ|خریدو|خریدیں|خریدنا|خریدنی|خرید|لانگ|बाय|बाई|खरीदो|खरीदें|खरीदना|खरीदनी|खरीद|लॉन्ग|लॉंग|लांग|khareedo|khareeden|khareed|kharido|kharid'],
  ['sell', 'سیل|بیچ|بیچو|بیچیں|بیچنا|بیچنی|فروخت|شارٹ|सेल|बेच|बेचो|बेचें|बेचना|बेचनी|शॉर्ट|शार्ट|becho|bechen|bechna|farokht'],
  ['stop', 'اسٹاپ|سٹاپ|स्टॉप|स्टाप'], ['target', 'ٹارگٹ|ٹارگیٹ|टारगेट|टार्गेट|टारगिट'], ['entry', 'انٹری|اینٹری|एंट्री|एन्ट्री'],
  ['now', 'ابھی|अभी|abhi'], ['limit', 'لمٹ|لمیٹ|लिमिट'], ['market', 'مارکیٹ|मार्केट|मार्किट'], ['half', 'آدھا|آدھی|ہاف|आधा|आधी|हाफ|aadha|aadhi|adha|adhi'],
  ['profit', 'پرافٹ|منافع|प्रॉफिट|मुनाफा'], ['book', 'بک|बुक'], ['cancel', 'کینسل|कैंसिल|कैंसल'], ['move', 'موو|मूव'], ['candle', 'کینڈل|कैंडल'], ['pips', 'پپس|पिप्स'], ['points', 'پوائنٹس|पॉइंट्स|पॉइंटस'],
  ['taking', 'لے رہا ہوں|لے رہے ہیں|لے رہی ہوں|ले रहा हूं|ले रहे हैं|ले रही हूं|le raha hoon|le raha hu|le raha hun|le rahe hain|le rahi hoon'],
  ['taken', 'لے لی|لے لیا|لے چکا|لی ہے|لیا ہے|ले ली|ले लिया|ली है|लिया है|le li|le liya|le chuka|li hai|liya hai'],
  ['doing', 'کر رہا ہوں|کر رہے ہیں|کر رہی ہوں|कर रहा हूं|कर रहे हैं|कर रही हूं|kar raha hoon|kar raha hu|kar raha hun|kar rahe hain|kar rahi hoon'],
  ['done', 'کر دیا|کر دی|کر لیا|کر لی|कर दिया|कर दी|कर लिया|कर ली|kar diya|kar di|kar liya|kar li|ho gayi|ho gaya|ہو گئی|ہو گیا|हो गई|हो गया'],
  ['do it', 'کر دو|کر دیں|کر لو|کر لیں|کرو|کریں|کرتے ہیں|कर दो|कर दें|कर लो|कर लें|करो|करें|करते हैं|kar do|kar dein|kar lo|kar lein|karo|karen|karein|karte hain'],
  ['will', 'گا|گے|گی|کریں گے|کروں گا|لیں گے|लेंगे|करेंगे|करूंगा|करूंगी|लूंगा|खरीदेंगे|बेचेंगे|karenge|karunga|karoonga|lenge|lunga|loonga|khareedenge|bechenge'],
  ['can', 'سکتے ہیں|سکتا ہے|سکتے|سکتا|सकते हैं|सकता है|सकते|सकता|sakte|sakta'],
  ['should', 'چاہیے|चाहिए|chahiye'],
  ['do not', 'مت|نہیں|نہ|मत|नहीं|ना|mat|nahi|nahin'], ['if', 'اگر|अगर|agar'], ['wait', 'انتظار|ویٹ|इंतजार|इंतज़ार|वेट|intezar|intezaar'], ['maybe', 'شاید|शायद|shayad'],
  ['when', 'جب|जब|jab'], ['after', 'بعد|बाद|baad'], ['above', 'اوپر|ऊपर|upar|oopar'], ['below', 'نیچے|नीचे|neeche|niche'],
  ['was', 'تھا|تھی|تھے|था|थी|थे|tha|thi'], ['of', 'کا|کے|کی|का|के|की|ka|ke|ki'],
];
// The numbers 1 to 99 have a word of their own each. Later spellings of the same number stand in OTHER.
const URDU = 'ایک دو تین چار پانچ چھ سات آٹھ نو دس گیارہ بارہ تیرہ چودہ پندرہ سولہ سترہ اٹھارہ انیس بیس اکیس بائیس تئیس چوبیس پچیس چھبیس ستائیس اٹھائیس انتیس تیس اکتیس بتیس تینتیس چونتیس پینتیس چھتیس سینتیس اڑتیس انتالیس چالیس اکتالیس بیالیس تینتالیس چوالیس پینتالیس چھیالیس سینتالیس اڑتالیس انچاس پچاس اکاون باون ترپن چون پچپن چھپن ستاون اٹھاون انسٹھ ساٹھ اکسٹھ باسٹھ ترسٹھ چونسٹھ پینسٹھ چھیاسٹھ سڑسٹھ اڑسٹھ انہتر ستر اکہتر بہتر تہتر چوہتر پچہتر چھہتر ستتر اٹھہتر اناسی اسی اکیاسی بیاسی تراسی چوراسی پچاسی چھیاسی ستاسی اٹھاسی نواسی نوے اکانوے بانوے ترانوے چورانوے پچانوے چھیانوے ستانوے اٹھانوے ننانوے';
const HINDI = 'एक दो तीन चार पांच छह सात आठ नौ दस ग्यारह बारह तेरह चौदह पंद्रह सोलह सत्रह अठारह उन्नीस बीस इक्कीस बाईस तेईस चौबीस पच्चीस छब्बीस सत्ताईस अट्ठाईस उनतीस तीस इकतीस बत्तीस तैंतीस चौंतीस पैंतीस छत्तीस सैंतीस अड़तीस उनतालीस चालीस इकतालीस बयालीस तैंतालीस चवालीस पैंतालीस छियालीस सैंतालीस अड़तालीस उनचास पचास इक्यावन बावन तिरपन चौवन पचपन छप्पन सत्तावन अट्ठावन उनसठ साठ इकसठ बासठ तिरसठ चौंसठ पैंसठ छियासठ सड़सठ अड़सठ उनहत्तर सत्तर इकहत्तर बहत्तर तिहत्तर चौहत्तर पचहत्तर छिहत्तर सतहत्तर अठहत्तर उनासी अस्सी इक्यासी बयासी तिरासी चौरासी पचासी छियासी सत्तासी अट्ठासी नवासी नब्बे इक्यानवे बानवे तिरानवे चौरानवे पचानवे छियानवे सत्तानवे अट्ठानवे निन्यानवे';
const OTHER: Record<string, number> = { چھے: 6, چھہ: 6, تیئیس: 23, چھ: 6, पाँच: 5, छः: 6, छे: 6, पन्द्रह: 15, अठाईस: 28, इकत्तीस: 31, चौंसठ: 64 };
const SCALES: Record<string, number> = { ہزار: 1000, हजार: 1000, हज़ार: 1000, hazar: 1000, hazaar: 1000, سو: 100, सौ: 100, لاکھ: 100_000, लाख: 100_000, lakh: 100_000 };

/** One spelling for letters that look the same but are stored differently. */
const plain = (s: string) => s.replaceAll('ي', 'ی').replaceAll('ك', 'ک').replaceAll('ہ', 'ه').replaceAll('ھ', 'ه').replaceAll('ۂ', 'ه').replaceAll('ँ', 'ं').replace(/[\u064b-\u0652\u0670\u093c]/g, '').normalize('NFKC').replace(/\u093c/g, '');
const NUMBERS = new Map<string, number>([...URDU.split(' ').map((w, i): [string, number] => [plain(w), i + 1]), ...HINDI.split(' ').map((w, i): [string, number] => [plain(w), i + 1]), ...Object.entries(OTHER).map(([w, n]): [string, number] => [plain(w), n])]);
const SCALE = new Map(Object.entries(SCALES).map(([w, n]) => [plain(w), n]));
const PHRASES = new Map(WORDS.flatMap(([english, list]) => list.split('|').map((w): [string, string] => [plain(w), english])));
const START = '(?<![\\p{L}\\p{M}\\p{N}])', END = '(?![\\p{L}\\p{M}\\p{N}])';
const PHRASE = new RegExp(`${START}(?:${[...PHRASES.keys()].sort((a, b) => b.length - a.length).join('|')})${END}`, 'gu');
const DIGITS = /[\u0660-\u0669\u06f0-\u06f9\u0966-\u096f]/g;
const POINT = new RegExp(`(\\d)\\s+(?:${['پوائنٹ', 'اعشاریہ', 'पॉइंट', 'दशमलव', 'point'].map(plain).join('|')})\\s+(\\d+)${END}`, 'gu');

/** "char hazar teen sau bees" is 4320. Words without a thousand or hundred stay as they are: "do" is also "give". */
function numbers(text: string): string {
  const words = text.split(/(\s+)/), out: string[] = [];
  for (let i = 0; i < words.length; ) {
    let total = 0, part: number | null = null, scaled = false, j = i, last = i, lowest = Infinity;
    for (; j < words.length; j += 2) {
      const w = words[j]!, scale = SCALE.get(w), n = /^\d{1,2}$/.test(w) ? Number(w) : NUMBERS.get(w);
      if (scale) {
        if (part === null && scaled || scale >= lowest) break;
        total += (part ?? 1) * scale; part = null; scaled = true; lowest = scale;
      } else if (n !== undefined && part === null) part = n;
      else break;
      last = j;
    }
    if (scaled) { out.push(String(total + (part ?? 0)), ...words.slice(last + 1, last + 2)); i = last + 2; } else { out.push(words[i]!); i++; }
  }
  return out.join('');
}

export function spokenToEnglish(raw: string): string {
  let text = plain(normalize(raw)).replace(DIGITS, (d) => { const c = d.codePointAt(0)!; return String(c - (c >= 0x966 ? 0x966 : c >= 0x6f0 ? 0x6f0 : 0x660)); }).replace(/[۔।]/g, '. ').replace(/،/g, ', ');
  text = text.replace(/\s+/g, ' ').trim();
  text = numbers(text).replace(PHRASE, (w) => PHRASES.get(w)!).replace(POINT, '$1.$2');
  // "4311 ka stop loss" puts the price before its name.
  text = text.replace(/(\d+(?:\.\d+)?)\s+of\s+(stop loss|stop|target|take profit|entry)\b/g, '$2 $1');
  // The "not" follows the verb: "buy mat karo" is "do not buy".
  text = text.replace(/\b(buy|sell|close|cancel|move|entry)((?:\s+(?!do not|now|stop|target)[^\s\d.,]+)?)\s+do not\b/g, 'do not $1$2');
  return text.replace(/(?:(?!\p{Script=Latin})\p{L}[\p{M}]*)+/gu, '').replace(/[^\S\n]+/g, ' ').trim();
}

const NOTHING = new Set(['COMMENTARY', 'UNKNOWN']);
/** Whether the rules understand an instruction in it. */
export const isInstruction = (events: ExtractedEvent[]): boolean => events.some((e) => !NOTHING.has(e.event_type));

const SIDE = '(?:buy|buying|long|sell|selling|short)', TRADE = `(?:${SIDE}|entry|trade|position)`, I = "(?:i am|i'm|im|we are|we're)";
const ACT = "(?:do it|doing|done|taking|taken|took|take it|entered|entering|activated|executed|triggered)";
const ENTERS = new RegExp([
  `\\b${I}\\s+(?:now\\s+|just\\s+|already\\s+)?(?:buying|selling|entering|going (?:long|short)|taking (?:this|the|a)\\b|(?:in (?:this |the |a )?)?${TRADE}\\b|in(?=\\s*(?:now|here|$)))`,
  "\\b(?:i|we)(?:'ve| have)?\\s+(?:just\\s+|now\\s+)?(?:bought|sold|entered|took|opened|executed|buy|sell|enter)\\b",
  `\\b${TRADE}\\b(?:\\s+[^\\s.]+){0,4}?\\s+${ACT}\\b`, `\\b${ACT}\\s+(?:[^\\s.]+\\s+){0,3}?${TRADE}\\b`,
  `\\b${TRADE}\\b(?:\\s+[^\\s.]+){0,3}?\\s+active\\b`, "\\b(?:it's|it is|we are|we're) (?:now )?active\\b", '\\bactive (?:now|done)\\b',
  `\\b(?:buy|sell)\\s+(?:[^\\s.]+\\s+){0,2}?now\\b`, `\\bnow\\s+(?:[^\\s.]+\\s+){0,2}?(?:buy|sell)\\b`,
  `\\b(?:let's|lets|go ahead and)\\s+(?:buy|sell|enter|go (?:long|short))\\b`,
].join('|'));
/** Plans, wishes, questions, the past and other people's trades are not an entry. */
const TALK = /\b(?:if|unless|when|once|after|until|wait|waiting|maybe|might|may|could|would|should|can|will|want|plan|planning|looking|watch|watching|possible|probably|consider|considering|thinking|expect|was|were|had|yesterday|last|earlier|do not|don't|not|no|never|people|they|he|she|example|suppose)\b|\?/;
const clauses = (english: string) => english.toLowerCase().split(/[!\n;]|\.(?=\s|$)/).filter((c) => c.trim());

/** Whether the speaker says that they enter a trade now, rather than talk about one. */
export const isEntering = (english: string): boolean => clauses(english).some((c) => ENTERS.test(c) && !TALK.test(c));
/** Whether it is a whole order: a direction with a price for the stop, without an "if". */
export const isOrder = (english: string, events: ExtractedEvent[]): boolean => events.some((e) => e.event_type === 'NEW_TRADE' && e.direction !== null && e.stop_loss !== null) && !clauses(english).some((c) => TALK.test(c));

export type Side = 'BUY' | 'SELL' | null;
export const sideOf = (english: string): Side => { const buy = /\b(?:buy|buying|bought|long)\b/i.test(english), sell = /\b(?:sell|selling|sold|short)\b/i.test(english); return buy === sell ? null : buy ? 'BUY' : 'SELL'; };

export function extractSpoken(english: string): Extraction {
  const events = extractWithRules(english).filter((e) => !NOTHING.has(e.event_type)), direction = sideOf(english);
  // "I'm selling here" is an entry too, although it names no price.
  if (!events.some((e) => e.event_type === 'NEW_TRADE') && direction && isEntering(english)) {
    const named = [...new Set(findInstruments(normalize(english)).map((i) => i.symbol))];
    return { extractor: 'speech + rules', events: [{ event_type: 'NEW_TRADE', instrument: named.length === 1 ? named[0]! : null, direction, entry: { type: 'MARKET', min: null, max: null }, stop_loss: null, stop_to_breakeven: false, take_profit: [],
      target_reached: null, close_percent: null, timeframe: null, extraction_confidence: 0.75, ambiguities: named.length > 1 ? [`More than one instrument is mentioned: ${named.join(', ')}.`] : [] }] };
  }
  return { extractor: 'speech + rules', events };
}

export interface ChartState { state: 'WAIT' | 'ACTIVE'; side: Side; line: string }
/** What is written on a chart about whether its trade has started: "WAIT FOR ACTIVE", "TRADE ACTIVE". */
export function chartStates(lines: string[]): ChartState[] {
  return lines.flatMap((line): ChartState[] => {
    const t = normalize(line).toLowerCase(), side = sideOf(t);
    if (/\b(?:wait|waiting|pending|not (?:yet )?active|inactive|no (?:re-?test )?(?:no )?trade|need(?:s|ed)?|after|if|when|once|until|will)\b/.test(t)) return [{ state: 'WAIT', side, line }];
    return /\b(?:active|activated|triggered|running|entered|in trade)\b/.test(t) ? [{ state: 'ACTIVE', side, line }] : [];
  });
}
