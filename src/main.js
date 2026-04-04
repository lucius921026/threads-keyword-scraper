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
                    shares: 0,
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
                // Threads displays engagement in this order: ❤️ Likes | 💬 Replies | 🔄 Reposts | ▶️ Shares
                
                // Debug: collect all aria-labels and numbers for analysis
                const debugInfo = { ariaLabels: [], numbers: [] };
                
                // Strategy 1: Find all interactive elements with aria-labels
                const buttons = el.querySelectorAll('div[role="button"], button, a[role="link"], [aria-label]');
                
                buttons.forEach(btn => {
                    const ariaLabel = btn.getAttribute('aria-label') || '';
                    if (!ariaLabel) return;
                    
                    const lowerLabel = ariaLabel.toLowerCase();
                    
                    // Find associated number - could be in aria-label itself or in child spans
                    let countText = '';
                    
                    // First try: extract from aria-label (e.g., "90 replies")
                    const ariaMatch = ariaLabel.match(/([\d,]+\.?\d*)\s*[KkMm]?/);
                    if (ariaMatch) {
                        countText = ariaMatch[0].trim();
                    } else {
                        // Second try: look in child spans
                        const spans = btn.querySelectorAll('span');
                        spans.forEach(span => {
                            const text = span.innerText?.trim();
                            if (text && /^[\d,]+\.?\d*\s*[KkMm]?$/.test(text)) {
                                if (!countText) countText = text;
                            }
                        });
                    }
                    
                    if (countText) {
                        debugInfo.ariaLabels.push({ label: ariaLabel, count: countText });
                    }
                    
                    if (!countText) return;
                    
                    const count = parseCountInPage(countText);
                    
                    // Like button (heart icon) - various patterns
                    if (lowerLabel.includes('like') || lowerLabel.includes('讚')) {
                        postData.likes = Math.max(postData.likes, count);
                    }
                    // Reply button (comment/speech bubble icon)
                    else if (lowerLabel.includes('repl') || lowerLabel.includes('comment') || 
                             lowerLabel.includes('回覆') || lowerLabel.includes('評論')) {
                        postData.replies = Math.max(postData.replies, count);
                    }
                    // Repost button (retweet/circular arrows icon)
                    else if (lowerLabel.includes('repost') || lowerLabel.includes('轉發') ||
                             lowerLabel.includes('quote')) {
                        postData.reposts = Math.max(postData.reposts, count);
                    }
                    // Share button (forward/send icon)
                    else if (lowerLabel.includes('share') || lowerLabel.includes('send') ||
                             lowerLabel.includes('分享') || lowerLabel.includes('傳送')) {
                        postData.shares = Math.max(postData.shares, count);
                    }
                });

                // Strategy 2: Fallback - find all numbers in DOM order
                if (postData.likes === 0 || postData.replies === 0) {
                    const allSpans = el.querySelectorAll('span');
                    const numbers = [];
                    
                    allSpans.forEach(span => {
                        const text = span.innerText?.trim();
                        // Must be ONLY a number (with optional K/M suffix)
                        if (text && /^[\d,]+\.?\d*\s*[KkMm]?$/.test(text)) {
                            // Avoid duplicates
                            if (!numbers.includes(text)) {
                                numbers.push(text);
                            }
                        }
                    });
                    
                    debugInfo.numbers = numbers;
                    
                    // Threads shows engagement in order: Likes, Replies, Reposts, Shares
                    if (numbers.length >= 4 && postData.likes === 0) {
                        postData.likes = parseCountInPage(numbers[0]);
                        postData.replies = parseCountInPage(numbers[1]);
                        postData.reposts = parseCountInPage(numbers[2]);
                        postData.shares = parseCountInPage(numbers[3]);
                    } else if (numbers.length === 3 && postData.likes === 0) {
                        postData.likes = parseCountInPage(numbers[0]);
                        postData.replies = parseCountInPage(numbers[1]);
                        postData.reposts = parseCountInPage(numbers[2]);
                    } else if (numbers.length === 2 && postData.likes === 0) {
                        postData.likes = parseCountInPage(numbers[0]);
                        postData.replies = parseCountInPage(numbers[1]);
                    } else if (numbers.length === 1 && postData.likes === 0) {
                        postData.likes = parseCountInPage(numbers[0]);
                    }
                }

                // Store debug info for first post
                if (i === 0) {
                    postData._debug = debugInfo;
                }

                postData.totalEngagement = postData.likes + postData.replies + postData.reposts + postData.shares;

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

        // Debug: log first post's engagement data and raw data
        if (posts.length > 0) {
            const first = posts[0];
            log.info(`📊 Sample engagement (first post): Likes=${first.likes}, Replies=${first.replies}, Reposts=${first.reposts}, Shares=${first.shares}`);
            
            if (first._debug) {
                log.info(`🔍 Debug - Found aria-labels: ${JSON.stringify(first._debug.ariaLabels)}`);
                log.info(`🔍 Debug - Found numbers in DOM: ${JSON.stringify(first._debug.numbers)}`);
                // Clean up debug data before saving
                delete first._debug;
            }
        }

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
