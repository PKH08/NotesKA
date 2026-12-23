const { Redis } = require("@upstash/redis");

const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();

const redis = url && token ? new Redis({ url, token }) : null;

module.exports = { redis };
