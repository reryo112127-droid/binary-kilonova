import { NextRequest, NextResponse } from 'next/server';
import { readHtml } from '../../../lib/readHtml';
import { injectMobileLayout, injectWebLayout } from '../../../lib/injectLayout';
import { ssrFetchRanking, injectSsrScript } from '../../../lib/ssrFetch';
import { injectHubSeo, replaceH1 } from '../../../lib/pageMeta';
import { edgeLookup, edgeStore } from '../../../lib/edgeCache';
import { fillById, productCardsHtml, rowCardHtml, type Product } from '../../../lib/landingPage';

export const dynamic = 'force-dynamic';

const MOBILE_UA = /Android|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile|mobile|CriOS/i;

export async function GET(request: NextRequest) {
    const ua = request.headers.get('user-agent') || '';
    const isMobile = MOBILE_UA.test(ua);

    const htmlFile = isMobile
        ? '/design/ranking.html'
        : '/design/web/ranking-2026.html';

    const edge = await edgeLookup(request.url, isMobile ? 'm' : 'w');
    if (edge.hit) return edge.hit;

    try {
        let html = await readHtml(request.url, htmlFile);
        html = isMobile ? injectMobileLayout(html, 'ranking', true) : injectWebLayout(html);
        html = injectHubSeo(html, {
            title: '2026年 AV作品ランキング 100選',
            description: '2026年に配信されたFANZA・MGSのAV作品を人気順に100位までランキング。レビュー数・お気に入り数をもとに毎日更新しています。',
            path: '/ranking/2026',
            breadcrumb: '2026年 作品ランキング',
        });
        html = replaceH1(html, '2026年 AV作品ランキング');

        // 一覧の中身をサーバ側で埋める（/ranking と同じ。生HTMLに作品リンクが0本だった・2026-10-22 実測）。
        // クライアントは innerHTML で描き直すので二重にならない。
        try {
            const ranking = await ssrFetchRanking(100) as Product[];
            if (isMobile) {
                html = injectSsrScript(html, '__SSR_RANKING_DATA__', ranking.slice(0, 30));
                html = fillById(html, 'ranking-grid', productCardsHtml(ranking.slice(0, 30)));
            } else {
                html = fillById(html, 'ranking-grid', ranking.map((p, i) => rowCardHtml(p, i + 1)).join(''));
            }
        } catch (e) {
            console.error('SSR ranking 2026 fetch failed:', e);
        }

        const resp = new NextResponse(html, {
            headers: {
                'Content-Type': 'text/html; charset=utf-8',
                'Cache-Control': 'public, s-maxage=1800, max-age=60',
                'CDN-Cache-Control': 'public, s-maxage=1800',
            },
        });
        await edgeStore(edge, resp);
        return resp;
    } catch {
        return new NextResponse('Not found', { status: 404 });
    }
}
