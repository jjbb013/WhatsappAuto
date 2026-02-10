/**
 * 配置文件 - 处理 Redis 连接和环境变量配置
 */

// 加载环境变量
require('dotenv').config();

// Redis 配置
const redis = require('ioredis');

// 创建 Redis 连接实例
const redisClient = new redis(process.env.REDIS_URL || 'redis://localhost:6379');

// 验证 Redis 连接
redisClient.on('connect', () => {
    console.log('✅ Redis connected successfully');
});

redisClient.on('error', (err) => {
    console.error('❌ Redis connection error:', err);
});

// 环境变量配置
const config = {
    // 服务器端口
    PORT: process.env.PORT || 3000,

    // API 认证密钥
    API_KEY: process.env.API_KEY || 'your-default-api-key',

    // 管理员登录凭证
    ADMIN_USER: process.env.ADMIN_USER || 'admin',
    ADMIN_PASS: process.env.ADMIN_PASS || 'password',

    // Webhook 回调 URL
    WEBHOOK_URL: process.env.WEBHOOK_URL || null,

    // Redis 连接
    REDIS_URL: process.env.REDIS_URL || 'redis://localhost:6379',

    // 超时设置
    MESSAGE_DELAY_MIN: 2000, // 最小延迟 2 秒
    MESSAGE_DELAY_MAX: 5000, // 最大延迟 5 秒
};

module.exports = {
    redisClient,
    config
};