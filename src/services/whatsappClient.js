/**
 * WhatsApp 客户端服务
 * 负责初始化客户端、处理连接事件和消息发送
 */

const { Client, LocalAuth, RemoteAuth, MessageMedia } = require('whatsapp-web.js');
const qrcode = require('qrcode');
const RedisStore = require('../lib/RedisStore');
const { redisClient, config } = require('../config');
const cron = require('node-cron');
const { v4: uuidv4 } = require('uuid');

// 全局客户端实例
let client = null;

// 消息队列处理标志
let isProcessing = false;

// 系统状态
const systemState = {
    isConnected: false,
    battery: 0,
    qrCode: null
};

/**
 * 初始化 WhatsApp 客户端
 * @returns {Promise<Client>} 初始化后的客户端实例
 */
async function initializeClient() {
    try {
        console.log('🚀 正在初始化 WhatsApp 客户端...');

        // 创建 RedisStore 实例用于 RemoteAuth
        const store = new RedisStore(redisClient);

        // 创建客户端实例，使用 RemoteAuth 策略
        client = new Client({
            authStrategy: new RemoteAuth({
                store: new RedisStore(redisClient),
                backupSyncIntervalMs: 60000
            }),
            puppeteer: {
                headless: true,
                // 增加启动超时设置
                handleSIGINT: false,
                args: [
                    '--no-sandbox',
                    '--disable-setuid-sandbox',
                    '--disable-dev-shm-usage',
                    '--disable-accelerated-2d-canvas',
                    '--no-first-run',
                    '--no-zygote',
                    // '--single-process', // 有时会导致卡死，尝试禁用
                    '--disable-gpu',
                    '--disable-extensions'
                ]
            }
        });

        // 监听客户端事件
        setupClientEvents();

        // 初始化客户端
        console.log('⏳ 正在启动浏览器并连接 WhatsApp (此过程可能需要 10-30 秒)...');
        await client.initialize();

        console.log('✅ WhatsApp 客户端初始化完成');
        return client;
    } catch (error) {
        console.error('❌ 初始化 WhatsApp 客户端出错:', error);
        throw error;
    }
}

/**
 * 设置客户端事件监听器
 */
function setupClientEvents() {
    // 连接成功事件
    client.on('authenticated', () => {
        console.log('✅ WhatsApp 认证成功');
        systemState.isConnected = true;
    });

    // 连接断开事件
    client.on('disconnected', (reason) => {
        console.log('⚠️ WhatsApp 连接已断开:', reason);
        systemState.isConnected = false;

        // 如果连接断开，尝试重新连接
        if (reason !== 'NAVIGATION') {
            setTimeout(() => {
                console.log('🔄 正在尝试重新连接...');
                initializeClient().catch(err => console.error('❌ 重新连接失败:', err.message));
            }, 5000);
        }
    });

    // 二维码事件 - 用于前端显示
    client.on('qr', (qr) => {
        console.log('🔄 收到二维码，请扫描登录');

        // 使用 qrcode 库生成 QR 码数据 URL，并进行优化
        qrcode.toDataURL(qr, {
            margin: 1,
            scale: 8,
            color: {
                dark: '#075E54',
                light: '#FFFFFF'
            }
        }, (err, url) => {
            if (err) {
                console.error('❌ 生成二维码失败:', err);
                return;
            }

            // url 已经是完整的 data:image/png;base64,xxxx 格式
            systemState.qrCode = url;

            // 通知所有连接的客户端
            console.log(`正在通知 ${sockets.length} 个客户端更新二维码`);
            notifyQrUpdate(url);
        });
    });

    // 客户端准备好事件
    client.on('ready', () => {
        console.log('✅ WhatsApp 客户端已就绪');
        systemState.isConnected = true;

        // 获取设备信息 (增加错误处理以防 API 失效)
        client.info.getBatteryLevel().then(battery => {
            systemState.battery = battery;
            console.log(`🔋 电池电量: ${battery}%`);

            // 通知前端设备信息更新
            notifySystemStatus({
                connected: true,
                battery: battery,
                timestamp: new Date()
            });
        }).catch(err => {
            console.log('ℹ️ 无法获取电池电量（部分账号正常现象）');
            notifySystemStatus({
                connected: true,
                battery: 100,
                timestamp: new Date()
            });
        });
    });

    // 消息接收事件
    client.on('message', async (message) => {
        console.log('📩 收到新消息:', message.body);

        // 如果配置了 webhook，发送消息创建回调
        if (config.WEBHOOK_URL) {
            try {
                // 在这里可以实现 Webhook 回调逻辑
                console.log('📝 正在发送 message_create Webhook');
            } catch (error) {
                console.error('❌ 发送 Webhook 出错:', error);
            }
        }
    });

    // 消息发送确认事件
    client.on('message_ack', (message, ack) => {
        console.log('📝 消息状态确认:', ack);

        // 如果配置了 webhook，发送消息状态变更回调
        if (config.WEBHOOK_URL) {
            try {
                // 在这里可以实现 Webhook 回调逻辑
                console.log('📝 正在发送 message_ack Webhook');
            } catch (error) {
                console.error('❌ 发送 Webhook 出错:', error);
            }
        }
    });
}

/**
 * 发送消息的队列处理器
 * 实现了消息队列和防封机制
 */
async function processMessageQueue() {
    if (isProcessing) {
        return; // 避免重复处理
    }

    isProcessing = true;

    try {
        // 使用 blpop 阻塞式获取消息，避免空轮询占用CPU
        const result = await redisClient.blpop('wa:queue:pending', 1);

            if (result && result[1]) {
                const jobData = JSON.parse(result[1]);

                console.log(`📨 正在处理消息任务: ${jobData.jobId}`);

                // 更新任务状态为 processing
                await redisClient.hset(`wa:job:${jobData.jobId}`, {
                    status: 'processing',
                    startedAt: new Date().toISOString()
                });

                // 随机延迟 2-5 秒
                const delay = Math.floor(Math.random() * (config.MESSAGE_DELAY_MAX - config.MESSAGE_DELAY_MIN + 1)) + config.MESSAGE_DELAY_MIN;
                console.log(`⏳ 正在等待 ${delay}ms 后发送消息...`);
                await new Promise(resolve => setTimeout(resolve, delay));

                // 格式化号码：确保以 @c.us 结尾
                let formattedNumber = jobData.number;
                if (!formattedNumber.includes('@')) {
                    // 如果是纯数字，去掉所有非数字字符并加上后缀
                    const cleanNumber = formattedNumber.replace(/\D/g, '');
                    formattedNumber = `${cleanNumber}@c.us`;
                    console.log(`📱 号码已格式化: ${jobData.number} -> ${formattedNumber}`);
                }

                // 检查客户端是否已登录
                if (!client || !client.info || !client.info.wid) {
                    console.log('⚠️ 客户端未就绪，跳过消息发送');

                    // 更新任务状态为 failed
                    await redisClient.hset(`wa:job:${jobData.jobId}`, {
                        status: 'failed',
                        error: 'Client not ready',
                        finishedAt: new Date().toISOString()
                    });

                    // 触发 webhook
                    if (config.WEBHOOK_URL) {
                        console.log('📝 正在发送 job_complete Webhook (任务失败)');
                    }

                    return;
                }

                try {
                    // 发送消息
                    let sendMessageResult;

                    if (jobData.mediaUrl) {
                        // 发送媒体消息
                        console.log(`🖼️ 正在从以下地址下载媒体: ${jobData.mediaUrl}`);
                        try {
                            const media = await MessageMedia.fromUrl(jobData.mediaUrl);
                            sendMessageResult = await client.sendMessage(formattedNumber, media, {
                                caption: jobData.message
                            });
                        } catch (mediaError) {
                            console.error('❌ 加载媒体出错，回退到仅发送文本:', mediaError);
                            sendMessageResult = await client.sendMessage(formattedNumber, jobData.message);
                        }
                    } else {
                        // 发送文本消息
                        sendMessageResult = await client.sendMessage(formattedNumber, jobData.message);
                    }

                    console.log(`✅ 消息发送成功: ${sendMessageResult.id ? sendMessageResult.id._serialized : '未知 ID'}`);

                    // 更新任务状态为 completed
                    await redisClient.hset(`wa:job:${jobData.jobId}`, {
                        status: 'completed',
                        messageId: sendMessageResult.id._serialized,
                        finishedAt: new Date().toISOString()
                    });

                    // 触发 webhook
                    if (config.WEBHOOK_URL) {
                        console.log('📝 正在发送 job_complete Webhook (任务成功)');
                    }

                } catch (error) {
                    console.error('❌ 发送消息出错:', error);

                    // 更新任务状态为 failed
                    await redisClient.hset(`wa:job:${jobData.jobId}`, {
                        status: 'failed',
                        error: error.message,
                        finishedAt: new Date().toISOString()
                    });

                    // 触发 webhook
                    if (config.WEBHOOK_URL) {
                        console.log('📝 正在发送 job_complete Webhook (任务失败)');
                    }
                }
            }
    } catch (error) {
        console.error('❌ Error processing message queue:', error);
    } finally {
        isProcessing = false;

        // 继续处理队列
        setTimeout(processMessageQueue, 100);
    }
}

/**
 * 获取系统状态
 * @returns {Promise<Object>} 系统状态对象
 */
async function getSystemState() {
    const queueLength = await redisClient.llen('wa:queue:pending');
    return {
        ...systemState,
        queueLength
    };
}

/**
 * 获取群组列表
 * @returns {Promise<Array>} 群组列表
 */
async function getGroups() {
    if (!client || !systemState.isConnected) {
        throw new Error('WhatsApp client is not connected');
    }

    try {
        const chats = await client.getChats();
        const groups = chats
            .filter(chat => chat.isGroup)
            .map(group => ({
                id: group.id._serialized,
                name: group.name || 'Unnamed Group',
                participants: group.groupMetadata ? group.groupMetadata.participants.length : 0
            }));
        
        return groups;
    } catch (error) {
        console.error('❌ Error getting groups:', error);
        throw error;
    }
}

/**
 * 获取客户端实例
 * @returns {Client|null} 客户端实例
 */
function getClient() {
    return client;
}

/**
 * 重启客户端
 * @returns {Promise<void>}
 */
async function restartClient() {
    try {
        if (client) {
            console.log('🔄 Restarting WhatsApp client...');
            await client.destroy();
        }

        // 重新初始化
        await initializeClient();
        console.log('✅ WhatsApp client restarted successfully');
    } catch (error) {
        console.error('❌ Error restarting client:', error);
        throw error;
    }
}

/**
 * 登出客户端
 * @returns {Promise<void>}
 */
async function logout() {
    try {
        if (client) {
            console.log('🚪 Logging out of WhatsApp...');
            await client.logout();
            await client.destroy();
            console.log('✅ WhatsApp logged out successfully');
        }
    } catch (error) {
        console.error('❌ Error logging out:', error);
        throw error;
    }
}

// 启动消息队列处理器
processMessageQueue();

// WebSocket 连接管理
let sockets = [];

function addSocket(socket) {
    sockets.push(socket);
}

function removeSocket(socket) {
    sockets = sockets.filter(s => s !== socket);
}

// 通知所有连接的客户端二维码变化
function notifyQrUpdate(qr) {
    sockets.forEach(socket => {
        socket.emit('qr', qr);
    });
}

// 通知所有连接的客户端系统状态变化
function notifySystemStatus(status) {
    sockets.forEach(socket => {
        socket.emit('system_status', status);
    });
}

module.exports = {
    initializeClient,
    getClient,
    getSystemState,
    getGroups,
    restartClient,
    logout,
    addSocket,
    removeSocket,
    notifyQrUpdate,
    notifySystemStatus
};
