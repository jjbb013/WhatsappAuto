/**
 * RedisStore 类 - 用于 whatsapp-web.js 的 RemoteAuth 策略
 * 实现 RemoteAuth 策略以在 Redis 中存储会话数据
 */

// 实现 RemoteAuth 所需的方法
class RedisStore {
    constructor(redisClient, options = {}) {
        this.redis = redisClient;
        this.prefix = 'wa:session:remote-auth';
        this.options = options;
    }

    /**
     * 检查会话是否存在
     * @param {string} id - 会话ID
     * @returns {Promise<boolean>} 是否存在
     */
    async sessionExists(id) {
        try {
            const exists = await this.redis.exists(`${this.prefix}-${id}`);
            return !!exists;
        } catch (error) {
            console.error('Error checking session existence:', error);
            return false;
        }
    }

    /**
     * 保存会话数据
     * @param {string} id - 会话ID
     * @param {Buffer|string} data - 会话数据
     * @returns {Promise<void>}
     */
    async save(id, data) {
        try {
            // 将 Buffer 或字符串转换为 Base64 字符串存储
            const base64Data = Buffer.isBuffer(data) ? data.toString('base64') : data;
            // 延长过期时间到 30 天，避免频繁扫码
            await this.redis.setex(`${this.prefix}-${id}`, 30 * 24 * 60 * 60, base64Data);
            console.log(`💾 Session data saved for ID: ${id} (Expires in 30 days)`);
        } catch (error) {
            console.error('Error saving session:', error);
            throw error;
        }
    }

    /**
     * 提取会话数据
     * @param {string} id - 会话ID
     * @returns {Promise<Buffer|string|null>} 会话数据
     */
    async extract(id) {
        try {
            const data = await this.redis.get(`${this.prefix}-${id}`);
            if (!data) {
                return null;
            }
            // 将 Base64 字符串转换回 Buffer
            return Buffer.from(data, 'base64');
        } catch (error) {
            console.error('Error extracting session:', error);
            return null;
        }
    }

    /**
     * 删除会话数据
     * @param {string} id - 会话ID
     * @returns {Promise<void>}
     */
    async delete(id) {
        try {
            await this.redis.del(`${this.prefix}-${id}`);
            console.log(`🗑️ Session data deleted for ID: ${id}`);
        } catch (error) {
            console.error('Error deleting session:', error);
            throw error;
        }
    }
}

module.exports = RedisStore;