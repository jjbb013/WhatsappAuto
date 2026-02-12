/**
 * API 路由文件
 * 实现所有 RESTful API 接口
 */

const express = require('express');
const router = express.Router();
const { getClient, getSystemState, getGroups, scheduleCronJob, stopCronJob, logout, restartClient } = require('../services/whatsappClient');
const { redisClient, config } = require('../config');
const { v4: uuidv4 } = require('uuid');
const cron = require('node-cron');

// 验证 API 密钥的中间件
function authenticateApiKey(req, res, next) {
    const authHeader = req.headers['authorization'];

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({
            error: 'Missing or invalid Authorization header'
        });
    }

    const token = authHeader.substring(7); // 移除 'Bearer ' 前缀

    if (token !== config.API_KEY) {
        return res.status(403).json({
            error: 'Invalid API key'
        });
    }

    next();
}

/**
 * 发送消息接口
 * POST /api/message
 */
router.post('/message', authenticateApiKey, async (req, res) => {
    try {
        const { number, message, mediaUrl } = req.body;

        // 参数验证
        if (!number || !message) {
            return res.status(400).json({
                error: 'Missing required fields: number and message'
            });
        }

        // 生成唯一任务ID
        const jobId = uuidv4();

        // 构造任务数据
        const jobData = {
            jobId,
            number,
            message,
            mediaUrl,
            createdAt: new Date().toISOString()
        };

        // 处理逗号分割的号码
        const numbers = number.split(',').map(n => n.trim()).filter(n => n);
        const results = [];

        for (const targetNumber of numbers) {
            const currentJobId = uuidv4();
            const currentJobData = {
                jobId: currentJobId,
                number: targetNumber,
                message,
                mediaUrl,
                createdAt: new Date().toISOString()
            };

            // 将任务添加到 Redis 队列
            await redisClient.lpush('wa:queue:pending', JSON.stringify(currentJobData));

            // 存储任务详情
            await redisClient.hset(`wa:job:${currentJobId}`, {
                status: 'queued',
                number: targetNumber,
                message,
                mediaUrl,
                createdAt: new Date().toISOString()
            });

            results.push({ jobId: currentJobId, number: targetNumber });
            console.log(`📦 Message queued for ${targetNumber} with job ID: ${currentJobId}`);
        }

        // 返回响应
        res.json({
            message: `成功将 ${results.length} 条消息加入发送队列`,
            jobs: results,
            status: 'queued'
        });

    } catch (error) {
        console.error('❌ Error queuing message:', error);
        res.status(500).json({
            error: 'Failed to queue message'
        });
    }
});

/**
 * 查询消息状态接口
 * GET /api/message/:jobId
 */
router.get('/message/:jobId', authenticateApiKey, async (req, res) => {
    try {
        const { jobId } = req.params;

        // 从 Redis 获取任务详情
        const jobDetails = await redisClient.hgetall(`wa:job:${jobId}`);

        if (!jobDetails || Object.keys(jobDetails).length === 0) {
            return res.status(404).json({
                error: 'Job not found'
            });
        }

        // 转换日期字符串为对象
        if (jobDetails.createdAt) {
            jobDetails.createdAt = new Date(jobDetails.createdAt);
        }
        if (jobDetails.startedAt) {
            jobDetails.startedAt = new Date(jobDetails.startedAt);
        }
        if (jobDetails.finishedAt) {
            jobDetails.finishedAt = new Date(jobDetails.finishedAt);
        }

        res.json(jobDetails);

    } catch (error) {
        console.error('❌ Error getting message status:', error);
        res.status(500).json({
            error: 'Failed to get message status'
        });
    }
});

/**
 * 系统状态接口
 * GET /api/status
 */
router.get('/status', authenticateApiKey, async (req, res) => {
    try {
        const client = getClient();

        // 获取系统状态
        const state = await getSystemState();

        // 获取队列长度
        const queueLength = await redisClient.llen('wa:queue:pending');

        // 获取电池状态
        let battery = state.battery;
        if (client && client.info && typeof client.info.getBatteryLevel === 'function') {
            try {
                battery = await client.info.getBatteryLevel();
            } catch (error) {
                console.error('Error getting battery level:', error);
            }
        } else {
            // 如果 API 不存在或不是函数，使用默认值
            battery = battery || 100;
        }

        res.json({
            connection: state.isConnected ? 'CONNECTED' : 'DISCONNECTED',
            battery,
            queueLength,
            qrCode: !state.isConnected ? state.qrCode : null
        });

    } catch (error) {
        console.error('❌ Error getting system status:', error);
        res.status(500).json({
            error: 'Failed to get system status'
        });
    }
});

/**
 * 登出接口
 * POST /api/logout
 */
router.post('/logout', authenticateApiKey, async (req, res) => {
    try {
        await logout();

        res.json({
            message: 'Logged out successfully'
        });

    } catch (error) {
        console.error('❌ Error logging out:', error);
        res.status(500).json({
            error: 'Failed to logout'
        });
    }
});

/**
 * 重启服务接口
 * POST /api/restart
 */
router.post('/restart', authenticateApiKey, async (req, res) => {
    try {
        await restartClient();

        res.json({
            message: 'Service restarted successfully'
        });

    } catch (error) {
        console.error('❌ Error restarting service:', error);
        res.status(500).json({
            error: 'Failed to restart service'
        });
    }
});

/**
 * 添加定时任务接口
 * POST /api/cron
 */
router.post('/cron', authenticateApiKey, async (req, res) => {
    try {
        const { cron: cronString, target, message, mediaUrl } = req.body;

        // 参数验证
        if (!cronString || !target || !message) {
            return res.status(400).json({
                error: 'Missing required fields: cron, target and message'
            });
        }

        // 生成唯一任务ID
        const cronId = uuidv4();

        // 存储任务配置
        await redisClient.hset(`wa:cron:${cronId}`, {
            cron: cronString,
            target,
            message,
            mediaUrl: mediaUrl || '',
            createdAt: new Date().toISOString()
        });

        // 添加到定时任务集合
        await redisClient.sadd('wa:crons', cronId);

        // 启动定时任务并注册到管理器
        scheduleCronJob(cronId, cronString, target, message, mediaUrl);

        console.log(`⏰ Cron job added with ID: ${cronId}`);

        res.json({
            cronId,
            message: 'Cron job added successfully'
        });

    } catch (error) {
        console.error('❌ Error adding cron job:', error);
        res.status(500).json({
            error: 'Failed to add cron job'
        });
    }
});

/**
 * 获取群组列表接口
 * GET /api/groups
 */
router.get('/groups', authenticateApiKey, async (req, res) => {
    try {
        const groups = await getGroups();
        res.json(groups);
    } catch (error) {
        console.error('❌ Error getting groups:', error);
        res.status(500).json({
            error: error.message || 'Failed to get groups'
        });
    }
});

/**
 * 获取定时任务列表接口
 * GET /api/cron
 */
router.get('/cron', authenticateApiKey, async (req, res) => {
    try {
        // 获取所有定时任务ID
        const cronIds = await redisClient.smembers('wa:crons');

        // 获取每个任务的详细信息
        const cronJobs = [];
        for (const cronId of cronIds) {
            const jobDetails = await redisClient.hgetall(`wa:cron:${cronId}`);

            // 转换日期字符串为对象
            if (jobDetails.createdAt) {
                jobDetails.createdAt = new Date(jobDetails.createdAt);
            }

            cronJobs.push({
                id: cronId,
                ...jobDetails
            });
        }

        res.json(cronJobs);

    } catch (error) {
        console.error('❌ Error getting cron jobs:', error);
        res.status(500).json({
            error: 'Failed to get cron jobs'
        });
    }
});

/**
 * 删除定时任务接口
 * DELETE /api/cron/:id
 */
router.delete('/cron/:id', authenticateApiKey, async (req, res) => {
    try {
        const { id } = req.params;

        // 1. 停止内存中的定时任务
        stopCronJob(id);

        // 2. 从定时任务集合中移除
        await redisClient.srem('wa:crons', id);

        // 3. 删除任务配置
        await redisClient.del(`wa:cron:${id}`);

        console.log(`🗑️ Cron job deleted and stopped with ID: ${id}`);

        res.json({
            message: 'Cron job deleted and stopped successfully'
        });

    } catch (error) {
        console.error('❌ Error deleting cron job:', error);
        res.status(500).json({
            error: 'Failed to delete cron job'
        });
    }
});

module.exports = router;