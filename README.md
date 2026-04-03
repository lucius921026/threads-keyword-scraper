# Threads Keyword Scraper

A free Apify Actor to search Threads by keywords/hashtags and extract post data including content, author, engagement metrics (likes, replies, reposts), and timestamps.

## Features

- 🔍 Search by keywords or hashtags
- 📊 Extract post content, author, URL, and engagement metrics
- 📅 Capture post timestamps
- ⚡ Optimized for Apify's free tier ($5/month compute credit)
- 🤖 Uses Playwright to simulate real browser behavior
- 🔄 No login required - scrapes public content only

## Input Configuration

```json
{
  "searchQueries": ["交友app", "交友軟體", "#科技新創"],
  "resultsLimit": 20,
  "searchFilter": "top"
}
```

### Parameters

- **searchQueries** (array, required): Keywords or hashtags to search
- **resultsLimit** (integer, default: 20): Max posts per keyword (1-100)
- **searchFilter** (string, default: "top"): "top" for popular posts or "recent" for newest

## Output Format

Each post includes:
- `keyword`: The search query used
- `text`: Post content
- `author`: Author's Threads handle
- `authorUrl`: Link to author's profile
- `postUrl`: Direct link to the post
- `likes`: Number of likes
- `replies`: Number of replies/comments
- `reposts`: Number of reposts/shares
- `totalEngagement`: Sum of likes + replies + reposts
- `timestamp`: Post publication time
- `scrapedAt`: When the post was scraped

## Deployment on Apify

1. In Apify Console, go to **Actors → My Actors → Create new**
2. Select **Link a Git repository**
3. Choose **GitHub** and authorize
4. Paste this repo URL and connect
5. Apify will build automatically
6. Set your input and click **Start**

## Cost

- Uses only Apify's free $5/month compute credit
- No additional charges
- One daily run consumes ~$0.01-0.05

## Legal Notice

This Actor scrapes publicly available content only. Always respect platform ToS and robots.txt. Use responsibly.
