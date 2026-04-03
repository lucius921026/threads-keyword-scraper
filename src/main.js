/**
 * Threads Keyword Scraper — Free Apify Actor
 *
 * Searches Threads by keywords/hashtags and extracts:
 * - Post text, author, URL
 * - Likes, replies, reposts count
 * - Timestamp
 *
 * Uses Playwright to render the JavaScript-heavy Threads pages.
 */

import { Actor } from 'apify';
import { PlaywrightCrawler, Dataset } from 'crawlee';

await Actor.init();

// ── Read input ──────────────────────────────────────────────
const input = await Actor.getInput() ?? {};
const {
    searchQueries = ['交友app', '交友軟體', 'app推薦'],
    resultsLimit = 20,
    searchFilter = 'top',
} = input;

console.log(`🔍 Will search ${searchQueries.length} keywords, limit ${resultsLimit} posts each`);
console.log(`📋 Keywords: ${searchQueries.join(', ')}`);
console.log(`📊 Sort: ${searchFilter}`);

// ── Helper: parse engagement numbers like "1.2K", "3.5M" ───
function parseCount(text) {
    if (!text) return 0;
    const cleaned = text.trim().replace(/,/g, '');
    const match = cleaned.match(/([\d.]+)\s*([KkMm])?/);
    if (!match) return 0;
    let num = parseFloat(match[1]);
    const suffix = (match[2] || '').toUpperCase();
    if (suffix === 'K') num *= 1000;
    if (suffix === 'M') num *= 1000000;
    return Math.round(num);
}

// ── Helper: scroll page to load more posts ──────────────────
async function autoScroll(page, maxScrolls = 8) {
    let previousHeight = 0;
    for (let i = 0; i < maxScrolls; i++) {
        const currentHeight = await page.evaluate(() => document.body.scrollHeight);
        if (currentHeight === previousHeight) break;
        previousHeight = currentHeight;
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        await page.waitForTimeout(2000);
    }
}

// ── Crawler setup ───────────────────────────────────────────
const crawler = new PlaywrightCrawler({
    headless: true,
    navigationTimeoutSecs: 60,
    requestHandlerTimeoutSecs: 120,
    maxRequestRetries: 2,

    launchContext: {
        launchOptions: {
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage',
            ],
        },
    },

    async requestHandler({ page, request, log }) {
        const { keyword } = request.userData;
        log.info(`🔎 Searching: "${keyword}"`);

        // Wait for initial page load
        await page.waitForLoadState('domcontentloaded');
        await page.waitForTimeout(3000);

        // Scroll down to load more posts
        const scrollsNeeded = Math.ceil(resultsLimit / 5);
        await autoScroll(page, Math.min(scrollsNeeded, 15));

        // ── Extract posts ───────────────────────────────────
        const posts = await page.evaluate((config) => {
            const { keyword, limit } = config;
            const results = [];

            // Threads renders posts in different possible structures
            // Try multiple selectors to be resilient to UI changes
            const postSelectors = [
                '[data-pressable-container="true"]',
                'article',
                '[role="article"]',
                'div[class*="FeedItem"]',
            ];

            let postElements = [];
            for (const selector of postSelectors) {
                postElements = document.querySelectorAll(selector);
                if (postElements.length > 0) break;
            }

            for (let i = 0; i < Math.min(postElements.length, limit); i++) {
                const el = postElements[i];
                const postData = {
                    keyword,
                    text: '',
                    author: '',
                    authorUrl: '',
                    postUrl: '',
                    likes: 0,
                    replies: 0,
                    reposts: 0,
                    totalEngagement: 0,
                    timestamp: '',
                    scrapedAt: new Date().toISOString(),
                };

                // ── Extract text content ────────────────────
                const textNodes = el.querySelectorAll('span, div[dir="auto"]');
                const texts = [];
                textNodes.forEach(node => {
                    const t = node.innerText?.trim();
                    // Skip very short strings (likely UI elements)
                    if (t && t.length > 10 && !t.startsWith('http')) {
                        texts.push(t);
                    }
                });
                // Take the longest text block as the main content
                postData.text = texts.sort((a, b) => b.length - a.length)[0] || '';

                // ── Extract author ──────────────────────────
                const authorLinks = el.querySelectorAll('a[href*="/@"]');
                if (authorLinks.length > 0) {
                    const href = authorLinks[0].getAttribute('href') || '';
                    postData.author = href.split('/@')[1]?.split('/')[0]?.split('?')[0] || '';
                    postData.authorUrl = href.startsWith('http')
                        ? href
                        : `https://www.threads.net${href}`;
                }

                // ── Extract post URL ────────────────────────
                const postLinks = el.querySelectorAll('a[href*="/post/"]');
                if (postLinks.length > 0) {
                    const href = postLinks[0].getAttribute('href') || '';
                    postData.postUrl = href.startsWith('http')
                        ? href
                        : `https://www.threads.net${href}`;
                }

                // ── Extract engagement metrics ──────────────
                // Method 1: aria-label attributes
                const interactiveEls = el.querySelectorAll('[aria-label]');
                interactiveEls.forEach(btn => {
                    const label = (btn.getAttribute('aria-label') || '').toLowerCase();
                    const numMatch = label.match(/([\d,.]+[km]?)/i);
                    const countText = numMatch ? numMatch[1] : '0';

                    if (label.includes('like') || label.includes('讚') || label.includes('♥')) {
                        postData.likes = Math.max(postData.likes, parseCountInPage(countText));
                    } else if (label.includes('repl') || label.includes('回覆') || label.includes('comment')) {
                        postData.replies = Math.max(postData.replies, parseCountInPage(countText));
                    } else if (label.includes('repost') || label.includes('轉') || label.includes('share')) {
                        postData.reposts = Math.max(postData.reposts, parseCountInPage(countText));
                    }
                });

                // Method 2: Look for visible number elements near icons
                if (postData.likes === 0 && postData.replies === 0) {
                    const allText = el.querySelectorAll('span');
                    const numbers = [];
                    allText.forEach(span => {
                        const t = span.innerText?.trim();
                        if (t && /^[\d,.]+[KkMm]?$/.test(t)) {
                            numbers.push(t);
                        }
                    });
                    // Typically order is: replies, reposts, likes
                    if (numbers.length >= 3) {
                        postData.replies = parseCountInPage(numbers[0]);
                        postData.reposts = parseCountInPage(numbers[1]);
                        postData.likes = parseCountInPage(numbers[2]);
                    } else if (numbers.length >= 1) {
                        postData.likes = parseCountInPage(numbers[numbers.length - 1]);
                    }
                }

                postData.totalEngagement = postData.likes + postData.replies + postData.reposts;

                // ── Extract timestamp ───────────────────────
                const timeEl = el.querySelector('time');
                if (timeEl) {
                    postData.timestamp = timeEl.getAttribute('datetime') || timeEl.innerText || '';
                }

                // Only save if we got meaningful content
                if (postData.text || postData.postUrl) {
                    results.push(postData);
                }
            }

            // Helper function (must be inside evaluate)
            function parseCountInPage(text) {
                if (!text) return 0;
                const cleaned = text.trim().replace(/,/g, '');
                const match = cleaned.match(/([\d.]+)\s*([KkMm])?/);
                if (!match) return 0;
                let num = parseFloat(match[1]);
                const suffix = (match[2] || '').toUpperCase();
                if (suffix === 'K') num *= 1000;
                if (suffix === 'M') num *= 1000000;
                return Math.round(num);
            }

            return results;
        }, { keyword, limit: resultsLimit });

        log.info(`✅ Found ${posts.length} posts for "${keyword}"`);

        // Save results to dataset
        if (posts.length > 0) {
            await Dataset.pushData(posts);
        }
    },
});

// ── Build search URLs and run ───────────────────────────────
const serpType = searchFilter === 'recent' ? 'recent' : 'default';

const requests = searchQueries.map(keyword => {
    const query = keyword.startsWith('#') ? keyword.substring(1) : keyword;
    return {
        url: `https://www.threads.net/search?q=${encodeURIComponent(query)}&serp_type=${serpType}`,
        userData: { keyword },
        uniqueKey: `search-${keyword}`,
    };
});

console.log(`🚀 Starting crawler with ${requests.length} search URLs...`);

await crawler.addRequests(requests);
await crawler.run();

// ── Summary ─────────────────────────────────────────────────
const dataset = await Dataset.open();
const { itemCount } = await dataset.getInfo() ?? { itemCount: 0 };
console.log(`\n🎉 Done! Total posts scraped: ${itemCount}`);

await Actor.exit();
