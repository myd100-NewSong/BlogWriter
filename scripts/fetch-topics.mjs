// 분야별 최신 뉴스/화제 소재를 RSS에서 모아 topics.json 으로 저장합니다.
// Node 20+ (전역 fetch 사용, 외부 패키지 없음)
import { readFile, writeFile } from 'node:fs/promises';

const GN = (path) => `https://news.google.com/rss/${path}${path.includes('?') ? '&' : '?'}hl=ko&gl=KR&ceid=KR:ko`;
const TOPIC = (name) => GN(`headlines/section/topic/${name}`);
const SEARCH = (q) => GN(`search?q=${encodeURIComponent(q)}`);

// 키는 index.html 의 버튼 data-cat 값과 반드시 같아야 합니다.
export const FEEDS = {
  '경제·주식·부동산': [TOPIC('BUSINESS'), SEARCH('증시 OR 부동산')],
  'IT·과학·AI·테크': [TOPIC('TECHNOLOGY'), TOPIC('SCIENCE')],
  '연예·방송·드라마': [TOPIC('ENTERTAINMENT')],
  '스포츠·프로야구·축구': [TOPIC('SPORTS'), SEARCH('프로야구')],
  '사회·생활·트렌드': [TOPIC('NATION'), TOPIC('HEALTH')],
  '화제 검색어': ['https://trends.google.com/trending/rss?geo=KR'],
};

const MAX_PER_CATEGORY = 8;

export function decode(s = '') {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

function tag(block, name) {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`));
  return m ? decode(m[1]) : '';
}

export function parseFeed(xml) {
  const items = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
  return items.map((block) => {
    let headline = tag(block, 'title');
    let source = tag(block, 'source');
    const link = tag(block, 'link');
    const pub = tag(block, 'pubDate');
    const traffic = tag(block, 'ht:approx_traffic');
    const relatedTitle = tag(block, 'ht:news_item_title');

    if (traffic || relatedTitle) {
      // 구글 트렌드 항목
      return {
        headline,
        source: '구글 트렌드',
        summary: [traffic ? `검색량 ${traffic}` : '', relatedTitle ? `관련 기사: ${relatedTitle}` : ''].filter(Boolean).join(' · '),
        link,
        pubDate: pub ? new Date(pub).toISOString() : '',
      };
    }
    // 구글 뉴스: "기사 제목 - 매체명" 형태에서 매체명 분리
    const idx = headline.lastIndexOf(' - ');
    if (idx > 0) {
      if (!source) source = headline.slice(idx + 3);
      headline = headline.slice(0, idx);
    }
    return {
      headline: headline.trim(),
      source,
      link,
      pubDate: pub && !isNaN(new Date(pub)) ? new Date(pub).toISOString() : '',
    };
  }).filter((it) => it.headline);
}

async function fetchFeed(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; topics-bot/1.0)' },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return parseFeed(await res.text());
}

async function main() {
  let previous = {};
  try { previous = JSON.parse(await readFile('topics.json', 'utf8')).categories || {}; } catch {}

  const categories = {};
  let okCount = 0;
  for (const [category, urls] of Object.entries(FEEDS)) {
    const collected = [];
    for (const url of urls) {
      try {
        collected.push(...(await fetchFeed(url)));
      } catch (e) {
        console.warn(`[실패] ${category} ${url} → ${e.message}`);
      }
    }
    // 중복 제거 후 최신순
    const seen = new Set();
    const unique = collected.filter((it) => {
      const key = it.headline.replace(/\s+/g, '');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    unique.sort((a, b) => (b.pubDate || '').localeCompare(a.pubDate || ''));
    if (unique.length) {
      categories[category] = unique.slice(0, MAX_PER_CATEGORY);
      okCount++;
    } else {
      categories[category] = previous[category] || []; // 실패 시 이전 데이터 유지
    }
  }

  if (okCount === 0) {
    console.error('모든 피드 수집에 실패했습니다.');
    process.exit(1);
  }

  // 내용이 바뀐 경우에만 파일을 갱신 (불필요한 커밋 방지)
  if (JSON.stringify(previous) === JSON.stringify(categories)) {
    console.log('변경 없음 — topics.json 을 갱신하지 않습니다.');
    return;
  }
  await writeFile('topics.json', JSON.stringify({ updatedAt: new Date().toISOString(), categories }, null, 2) + '\n');
  console.log(`topics.json 갱신 완료 (${okCount}/${Object.keys(FEEDS).length} 분야 성공)`);
}

import { fileURLToPath } from 'node:url';
if (process.argv[1] === fileURLToPath(import.meta.url)) main();
