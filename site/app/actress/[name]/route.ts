import { NextRequest, NextResponse } from 'next/server';
import { readHtml } from '../../../lib/readHtml';
import { injectMobileLayout, injectWebLayout } from '../../../lib/injectLayout';
import { fetchProducts, productCardsHtml, replaceGridInner, esc, type Product } from '../../../lib/landingPage';
import { edgeLookup, edgeStore } from '../../../lib/edgeCache';
import { fetchActressProfile, profileHtml, profileSummary } from '../../../lib/actressProfile';
import { readLpCards } from '../../../lib/lpCache';
import { readStaticCacheAsync } from '../../../lib/staticCache';

/**
 * 索引対象の女優名（= サイトマップ掲載）。掲載外の女優ページは noindex にする（2026-09-13）。
 * Search Console でソフト404 4,857件の例が全部女優ページで、作品1〜3件の薄いページが多かった。
 * 掲載基準は scripts/generate-weekly-cache.mjs の genActressList()（4作以上 or 全作品が直近1年＝新人）。
 * 2万件の配列を毎回走査しないよう isolate 内で Set にして持つ。読めなければ null（＝noindex にしない）。
 */
let _indexableActresses: Set<string> | null = null;
async function indexableActresses(): Promise<Set<string> | null> {
    if (_indexableActresses) return _indexableActresses;
    const sm = await readStaticCacheAsync<{ actresses?: string[] }>('sitemap_actresses.json').catch(() => null);
    if (!sm?.actresses?.length) return null;
    _indexableActresses = new Set(sm.actresses);
    return _indexableActresses;
}

/**
 * 静的キャッシュの1女優あたり収録上限（scripts/build_actress_cache.mjs の ACTRESS_CACHE_PER と同じ）。
 * 収録数がこれ未満なら「その女優の全件が入っている」ので、続きのページは無い。
 */
const ACTRESS_CACHE_PER = 60;

export const dynamic = 'force-dynamic';

const MOBILE_UA = /Android|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile|mobile|CriOS/i;
const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || 'https://avrankings.com';
const SSR_COUNT = 30;

// 取得作品の出演者から、本人以外の共演女優を頻度順に抽出(内部リンク用)
function collectCoStars(products: Product[], self: string): string[] {
    const selfNorm = self.trim();
    const clean = (s: string) => !!s && s.length > 1 && s.length <= 30 && !/\d+歳|[（()【】\[\]]/.test(s) && s !== '----';
    const counts = new Map<string, number>();
    for (const p of products) {
        for (const raw of String(p.actresses || '').split(/[,、/／]+/)) {
            const n = raw.trim();
            if (!clean(n) || n === selfNorm) continue;
            counts.set(n, (counts.get(n) || 0) + 1);
        }
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([n]) => n);
}

const pagePath = (base: string, p: number) => (p > 0 ? `${base}?page=${p}` : base);

/**
 * 素人名義（作中の名前）で出ている作品。MGS の素人作品は「ゆい 22歳 OL, 永原ゆい」のように
 * 役名と本名が同じ欄に入っているが、一覧 API とカードは整形済みの名前しか返さないので、
 * 女優名義の作品と見分けがつかなかった。scripts/build_amateur_alias_index.mjs が生の値から焼いた
 * 索引（{女優名: [[品番, 役名], ...]}）を引き、一覧の「女優名義／素人名義」の切り替えに渡す。
 */
async function amateurAliasWorks(name: string, aliases: string[]): Promise<Record<string, string>> {
    const index = await readStaticCacheAsync<Record<string, [string, string][]>>('amateur_alias_index.json').catch(() => null);
    const out: Record<string, string> = {};
    if (!index) return out;
    for (const n of [name, ...aliases]) {
        for (const [id, alias] of index[n] ?? []) out[id.toLowerCase()] ??= alias;
    }
    return out;
}

// 一覧の上の切り替えボタン。押すと window.setCastMode（テンプレの一覧描画）が絞り込む
function castModeTabs(aliasCount: number): string {
    const btn = (mode: string, label: string, on: boolean) =>
        `<button type="button" data-cast-mode="${mode}" onclick="window.setCastMode&&window.setCastMode('${mode}')" class="rounded-full px-4 py-1.5 text-xs font-bold border ${on ? 'bg-primary text-white border-primary' : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'}">${label}</button>`;
    return `<div id="cast-mode-tabs" class="flex gap-2 px-4 pt-3 pb-1">${btn('real', '女優名義', true)}${btn('alias', `素人名義（${aliasCount}）`, false)}</div>`;
}

/**
 * 出演作品を **静的キャッシュ優先** で取る（2026-09-11）。
 * 従来は毎回 /api/products 経由で D1 を読んでおり、女優ページのクロールがそのまま
 * D1 の日次読取枠を消費していた（ASSETS の静的JSONは D1 枠を消費しない）。
 *  - キャッシュ範囲内のページ … 静的カードで返す（D1 0行）
 *  - 範囲外で、収録数が上限未満 … その女優の作品はもう無い（空＝404）
 *  - 範囲外で、上限まで入っている … 続きは D1 に任せる（深いページだけ）
 *  - キャッシュに無い女優 … 従来どおり D1
 */
async function fetchActressProducts(
    req: NextRequest, name: string, apiQuery: string, offset: number,
): Promise<{ products: Product[]; hasNext: boolean }> {
    // 女優ページは新着順が既定（2026-10-08）。静的キャッシュは人気順で並んでいるので配信日の新しい順に並べ直す。
    const day = (v: unknown) => String(v ?? '').replace(/\//g, '-').slice(0, 10);
    const cached = await readLpCards('actress', name).catch(() => null);
    const cards = cached ? [...cached].sort((a, b) =>
        day((b as Record<string, unknown>).sale_start_date).localeCompare(day((a as Record<string, unknown>).sale_start_date))) : null;
    if (cards) {
        const truncated = cards.length >= ACTRESS_CACHE_PER;
        if (offset < cards.length) {
            return {
                products: cards.slice(offset, offset + SSR_COUNT) as Product[],
                hasNext: offset + SSR_COUNT < cards.length || truncated,
            };
        }
        if (!truncated) return { products: [], hasNext: false };
    }
    const products = await fetchProducts(req, apiQuery, SSR_COUNT, offset);
    return { products, hasNext: products.length === SSR_COUNT };
}

export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ name: string }> },
) {
    const { name } = await params;
    const actressName = decodeURIComponent(name);
    const ua = request.headers.get('user-agent') || '';
    const isMobile = MOBILE_UA.test(ua);
    const htmlFile = isMobile ? '/design/search-actress.html' : '/design/web/search-actress.html';

    const page = Math.max(0, parseInt(new URL(request.url).searchParams.get('page') || '0', 10) || 0);
    const offset = page * SSR_COUNT;

    // エッジキャッシュ優先(再クロール・リピート訪問は Worker非起動=無料枠を保護)
    const edge = await edgeLookup(request.url, isMobile ? 'm' : 'w');
    if (edge.hit) return edge.hit;

    try {
        // 出演作品をD1から同一プロセスで取得(本番でSSRカード化＝索引可能に)。
        // excludeBest=1 は検索バー・詳細検索(/search)と同じ既定。付けないと同じ女優でも
        // 入口によって件数が食い違う（実測: 三上悠亜 検索284件 / 女優ページ330件）。
        const apiQuery = `actress=${encodeURIComponent(actressName)}&sort=new&excludeBest=1`;
        // プロフィールは静的シャード(0.4MB以下)から。作品取得と並行して引く。
        const [{ products, hasNext }, profile, indexable] = await Promise.all([
            fetchActressProducts(request, actressName, apiQuery, offset),
            fetchActressProfile(actressName),
            indexableActresses(),
        ]);
        // 作品0件(=中身が空)は 200の薄いHTMLだとGoogleが「ソフト404」と判定するため404を返す。
        if (products.length === 0) return new NextResponse('Not found', { status: 404 });
        const coStars = collectCoStars(products, actressName);
        const aliasWorks = await amateurAliasWorks(actressName, profile?.aliases ?? []);
        // サイトマップ掲載外（作品3件以下で新人でもない等）は noindex,follow。リンクはたどらせる。
        const noindex = !!indexable && !indexable.has(actressName);

        let html = await readHtml(request.url, htmlFile);
        html = isMobile ? injectMobileLayout(html, 'search') : injectWebLayout(html);

        // プレースホルダ「女優名」を実名へ(生HTMLでGooglebotに実名が見えるように)
        html = html.replace(/(<h1[^>]*>)女優名(<\/h1>)/, `$1${esc(actressName)}$2`);
        html = html.replace(/(<h2 id="actress-name"[^>]*>)女優名(<\/h2>)/, `$1${esc(actressName)}$2`);
        // フォローボタン（ブラウザ保存。ホームの「フォロー中の女優の新作・予約」に出る）。
        // 名前欄はモバイルが <h2 id="actress-name">、PCが <h1 id="actress-name">。
        const followBtn = `<div class="my-2"><button type="button" data-follow-act="${esc(actressName)}" onclick="toggleFollowActress(this.dataset.followAct)" class="inline-flex items-center rounded-full px-4 py-1.5 text-xs font-bold bg-primary text-white">＋ フォロー</button>`
            + `<p class="hidden md:block text-[10px] text-slate-400 mt-1">フォローすると、新作・予約がホームに表示されます</p></div>`
            + `<script>window.paintFollowBtns&&window.paintFollowBtns();</script>`;
        html = html.replace(/(<(h1|h2) id="actress-name"[^>]*>[\s\S]*?<\/\2>)/, (_m, el: string) => el + followBtn);

        // ─ SEO meta(既存ベース＋ItemList/Breadcrumb、ページネーション、noindex) ─
        const base = `/actress/${encodeURIComponent(actressName)}`;
        const canonical = `${SITE_URL}${pagePath(base, page)}`;
        const seoTitle = `${esc(actressName)} | AV女優 出演作品・プロフィール | AVランキング`;
        // 身長/カップ/出身を description に入れて「女優名＋身長」等の長尾クエリに当てる
        const desc = `${esc(actressName)}の出演AV作品を人気順に掲載。${esc(profileSummary(profile))}`
            + `FANZA・MGSの新作・人気作・サンプル動画・最安値をまとめてチェック。`;
        const person: Record<string, unknown> = {
            '@context': 'https://schema.org', '@type': 'Person', name: actressName, url: `${SITE_URL}${base}`,
        };
        {
            const h = parseInt(String(profile?.height ?? ''), 10);
            if (Number.isFinite(h) && h > 0) person.height = { '@type': 'QuantitativeValue', value: h, unitCode: 'CMT' };
            if (profile?.birthday && /^\d{4}-\d{2}-\d{2}/.test(profile.birthday)) person.birthDate = profile.birthday.slice(0, 10);
            if (profile?.image_url) person.image = profile.image_url;
            const alt = (profile?.aliases ?? []).filter(a => a && a !== actressName).slice(0, 6);
            if (alt.length) person.alternateName = alt;
        }
        const ld = [
            person,
            {
                '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
                    { '@type': 'ListItem', position: 1, name: 'ホーム', item: `${SITE_URL}/` },
                    { '@type': 'ListItem', position: 2, name: 'AV女優', item: `${SITE_URL}/ranking/actress` },
                    { '@type': 'ListItem', position: 3, name: actressName, item: `${SITE_URL}${base}` },
                ],
            },
        ];
        if (products.length) ld.push({
            '@context': 'https://schema.org', '@type': 'ItemList', name: `${actressName}の出演作品`,
            itemListElement: products.map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: `${SITE_URL}/product/${encodeURIComponent(String(p.product_id))}` })),
        } as unknown as typeof ld[0]);

        const metaBlock = [
            `<title>${seoTitle}</title>`,
            `<meta name="description" content="${desc}"/>`,
            noindex ? `<meta name="robots" content="noindex,follow"/>` : '',
            `<link rel="canonical" href="${canonical}"/>`,
            page > 0 ? `<link rel="prev" href="${SITE_URL}${pagePath(base, page - 1)}"/>` : '',
            hasNext ? `<link rel="next" href="${SITE_URL}${pagePath(base, page + 1)}"/>` : '',
            `<meta property="og:title" content="${seoTitle}"/>`,
            `<meta property="og:description" content="${desc}"/>`,
            `<meta property="og:url" content="${canonical}"/>`,
            `<meta property="og:type" content="profile"/>`,
            profile?.image_url ? `<meta property="og:image" content="${esc(profile.image_url)}"/>` : '',
            `<meta name="twitter:card" content="summary"/>`,
            ...ld.map(j => `<script type="application/ld+json">${JSON.stringify(j)}</script>`),
        ].filter(Boolean).join('\n');
        html = html.replace(/<title>[^<]*<\/title>/, metaBlock);

        // プロフィール表＋固有intro文をグリッド直前に挿入(索引テキスト)
        // 画面上のプロフィールはページ上部（クライアントが /api/actress から描く）と重複するので隠す。
        // 生HTMLには残す（上部は JS 描画で、検索エンジンが読めるプロフィールはこちらだけのため）
        const profileBlock = profileHtml(actressName, profile, esc).replace('<section class="', '<section class="hidden ');
        // プロフィール表を出せたときは同じ内容をintroに繰り返さない
        const introFacts = profileBlock ? '' : profileSummary(profile);
        const intro = profileBlock
            + `<section class="px-4 pt-2 pb-1"><p class="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">`
            + `${esc(actressName)}の出演AV作品を人気順に表示しています。${esc(introFacts)}`
            + `サンプル動画・両プラットフォームの最安値・共演女優を確認できます。`
            + `</p></section>`;
        // 素人名義の作品があれば「女優名義／素人名義」の切り替えを出す（無ければ従来どおり1つの一覧）
        const aliasCount = Object.keys(aliasWorks).length;
        const tabs = aliasCount ? castModeTabs(aliasCount) : '';
        html = html.replace(/<div[^>]*id="products-grid"[^>]*>/, m => intro + tabs + m);
        if (aliasCount) html = html.replace('</head>', `<script>window.__ALIAS_WORKS__=${JSON.stringify(aliasWorks).replace(/</g, '\\u003c')};</script>\n</head>`);

        // SSR作品カードをグリッドへ(クライアントの埋め込みローダが上書きするが、生HTMLには残り索引に効く)
        if (products.length) html = replaceGridInner(html, productCardsHtml(products));

        // 共演女優リンク＋ページネーションをフッター前へ
        let extra = '';
        if (coStars.length) {
            extra += `<section class="px-4 py-4 border-t border-slate-200 dark:border-slate-800"><h2 class="text-sm font-bold mb-2 text-slate-700 dark:text-slate-300">共演が多い女優</h2><div class="flex flex-wrap gap-2">`
                + coStars.map(c => `<a class="inline-flex items-center rounded-full border border-slate-200 dark:border-slate-700 px-3 py-1 text-xs hover:border-primary hover:text-primary" href="/actress/${encodeURIComponent(c)}">${esc(c)}</a>`).join('')
                + `</div></section>`;
        }
        if (page > 0 || hasNext) {
            const link = (href: string, label: string) => `<a class="rounded-full border border-slate-200 dark:border-slate-700 px-4 py-1.5 text-xs font-medium hover:border-primary hover:text-primary" href="${esc(href)}">${label}</a>`;
            const prev = page > 0 ? link(pagePath(base, page - 1), '‹ 前へ') : '<span></span>';
            const next = hasNext ? link(pagePath(base, page + 1), '次へ ›') : '<span></span>';
            extra += `<nav class="flex items-center justify-between px-4 py-4">${prev}<span class="text-[11px] text-slate-400">ページ ${page + 1}</span>${next}</nav>`;
        }
        if (extra) html = html.replace('<footer id="site-footer"', extra + '<footer id="site-footer"');

        const resp = new NextResponse(html, {
            headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, s-maxage=3600, max-age=120', 'CDN-Cache-Control': 'public, s-maxage=3600' },
        });
        await edgeStore(edge, resp);
        return resp;
    } catch {
        return new NextResponse('Not found', { status: 404 });
    }
}
