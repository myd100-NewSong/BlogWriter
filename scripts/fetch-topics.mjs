// 분야별 최신 뉴스/화제 소재를 RSS 등에서 모아 topics.json 으로 저장합니다.
// Node 20+ (전역 fetch 사용, 외부 패키지 없음)
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const GN = (path) => `https://news.google.com/rss/${path}${path.includes('?') ? '&' : '?'}hl=ko&gl=KR&ceid=KR:ko`;
const TOPIC = (name) => GN(`headlines/section/topic/${name}`);
const SEARCH = (q) => GN(`search?q=${encodeURIComponent(q)}`);
const TRENDS = (geo, label) => ({ url: `https://trends.google.com/trending/rss?geo=${geo}`, label: `구글 트렌드(${label})` });

// 키는 index.html 의 버튼 data-cat 값과 반드시 같아야 합니다.
// 각 소스: 문자열(RSS 주소) | { url, label } | { ezme: true }
export const FEEDS = {
  '경제·주식·부동산': [TOPIC('BUSINESS'), SEARCH('증시 OR 부동산')],
  'IT·과학·AI·테크': [TOPIC('TECHNOLOGY'), TOPIC('SCIENCE')],
  '연예·방송·드라마': [TOPIC('ENTERTAINMENT')],
  '사회·생활·트렌드': [TOPIC('NATION'), TOPIC('HEALTH')],
  '해외·미국': [SEARCH('미국 when:1d'), TRENDS('US', '미국')],
  '해외·유럽': [SEARCH('유럽 OR 영국 OR 독일 OR 프랑스 when:1d'), TRENDS('GB', '영국'), TRENDS('DE', '독일'), TRENDS('FR', '프랑스')],
  '화제 검색어': [TRENDS('KR', '한국')],
  '실시간 검색어(ezme)': [{ ezme: true }],
};

const MAX_PER_CATEGORY = 8;
const EZME_URL = 'https://rank.ezme.net/';
const EZME_MAX_AGE_DAYS = 3; // 이 사이트의 기준 날짜가 이보다 오래되면 사용하지 않음

export function decode(s = '') {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .trim();
}

function tag(block, name) {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`));
  return m ? decode(m[1]) : '';
}

export function parseFeed(xml, label = '') {
  const items = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
  return items.map((block) => {
    let headline = tag(block, 'title');
    let source = tag(block, 'source');
    const link = tag(block, 'link');
    const pub = tag(block, 'pubDate');
    const traffic = tag(block, 'ht:approx_traffic');
    const relatedTitle = tag(block, 'ht:news_item_title');
    const pubISO = pub && !isNaN(new Date(pub)) ? new Date(pub).toISOString() : '';

    if (traffic || relatedTitle) {
      // 구글 트렌드 항목
      return {
        headline,
        source: label || '구글 트렌드',
        summary: [traffic ? `검색량 ${traffic}` : '', relatedTitle ? `관련 기사: ${relatedTitle}` : ''].filter(Boolean).join(' · '),
        link,
        pubDate: pubISO,
      };
    }
    // 구글 뉴스: "기사 제목 - 매체명" 형태에서 매체명 분리
    const idx = headline.lastIndexOf(' - ');
    if (idx > 0) {
      if (!source) source = headline.slice(idx + 3);
      headline = headline.slice(0, idx);
    }
    return { headline: headline.trim(), source, link, pubDate: pubISO };
  }).filter((it) => it.headline);
}

// rank.ezme.net : 화면 텍스트에서 '인기검색어 순위' / '뉴스이슈 순위' 목록을 읽음
export function parseEzme(html, now = new Date()) {
  const text = decode(
    html
      .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, '')
      .replace(/<[^>]+>/g, '\n')
  );
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const dateMatch = text.match(/실시간 순위\s*(\d{4}-\d{2}-\d{2})/);
  if (!dateMatch) return { items: [], note: 'ezme 순위 페이지의 기준 날짜를 찾지 못했습니다. 페이지 구조가 바뀌었을 수 있습니다.' };

  const baseDate = dateMatch[1];
  const ageDays = (now.getTime() - new Date(baseDate + 'T00:00:00+09:00').getTime()) / 86400000;
  if (isNaN(ageDays) || ageDays > EZME_MAX_AGE_DAYS) {
    return { items: [], note: `ezme 순위 페이지의 기준 날짜가 ${baseDate}로 오래되어 사용하지 않았습니다. (사이트가 갱신되지 않는 것으로 보입니다.)` };
  }

  const items = [];
  let section = null;
  for (const line of lines) {
    if (/^인기검색어 순위/.test(line)) { section = '인기검색어'; continue; }
    if (/^뉴스이슈 순위/.test(line)) { section = '뉴스이슈'; continue; }
    if (/^음악순위/.test(line)) { section = null; continue; }
    if (!section) continue;
    const m = line.match(/^(\d{1,2})\.\s*(.+)$/);
    if (m && Number(m[1]) <= 5) {
      items.push({
        headline: m[2].trim(),
        source: 'ezme 실시간 순위',
        summary: `${section} ${m[1]}위 (${baseDate} 기준)`,
        link: EZME_URL,
        pubDate: new Date(baseDate + 'T00:00:00+09:00').toISOString(),
      });
    }
  }
  if (!items.length) return { items: [], note: 'ezme 순위 목록을 해석하지 못했습니다. 페이지 구조가 바뀌었을 수 있습니다.' };
  return { items };
}

async function get(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; topics-bot/1.0)' },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

async function collect(src) {
  if (typeof src === 'string') return { items: parseFeed(await get(src)) };
  if (src.ezme) return parseEzme(await get(EZME_URL));
  return { items: parseFeed(await get(src.url), src.label || '') };
}

async function main() {
  let prev = {};
  try { prev = JSON.parse(await readFile('topics.json', 'utf8')); } catch {}
  const previous = prev.categories || {};
  const previousNotes = prev.notes || {};

  const categories = {};
  const notes = {};
  let okCount = 0;

  for (const [category, sources] of Object.entries(FEEDS)) {
    const perSource = Math.ceil(MAX_PER_CATEGORY / sources.length);
    const collected = [];
    let note = '';
    for (const src of sources) {
      try {
        const r = await collect(src);
        if (r.note) note = r.note;
        collected.push(...r.items.slice(0, Math.max(perSource, sources.length > 1 ? perSource : MAX_PER_CATEGORY)));
      } catch (e) {
        console.warn(`[실패] ${category} ${typeof src === 'string' ? src : (src.url || 'ezme')} → ${e.message}`);
      }
    }
    // 중복 제거 후 최신순
    const seen = new Set();
    const unique = collected.filter((it) => {
      const key = it.headline.replace(/\s+/g, '').toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    unique.sort((a, b) => (b.pubDate || '').localeCompare(a.pubDate || ''));

    if (unique.length) {
      categories[category] = unique.slice(0, MAX_PER_CATEGORY);
      okCount++;
    } else if (note) {
      categories[category] = [];       // 오래된 데이터는 이전 값으로도 보여주지 않음
      notes[category] = note;
      console.warn(`[안내] ${category}: ${note}`);
    } else {
      categories[category] = previous[category] || [];  // 일시 실패 시 이전 데이터 유지
      if (previousNotes[category]) notes[category] = previousNotes[category];
    }
  }

  if (okCount === 0) {
    console.error('모든 피드 수집에 실패했습니다.');
    process.exit(1);
  }

  // 내용이 바뀐 경우에만 파일을 갱신 (불필요한 커밋 방지)
  if (JSON.stringify(previous) === JSON.stringify(categories) && JSON.stringify(previousNotes) === JSON.stringify(notes)) {
    console.log('변경 없음 — topics.json 을 갱신하지 않습니다.');
    return;
  }
  await writeFile('topics.json', JSON.stringify({ updatedAt: new Date().toISOString(), categories, notes }, null, 2) + '\n');
  console.log(`topics.json 갱신 완료 (${okCount}/${Object.keys(FEEDS).length} 분야 수집)`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
