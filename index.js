/**
 * 主应用文件
 * 整合所有组件并启动 Express 服务器
 */

// 引入必要的模块
const express = require('express');
const cors = require('cors');
const http = require('http');
const socketIo = require('socket.io');
const { initializeClient, addSocket, removeSocket } = require('./src/services/whatsappClient');
const { config } = require('./src/config');
const apiRoutes = require('./src/routes/api');

// 创建 Express 应用
const app = express();
const server = http.createServer(app);
const io = socketIo(server);

// 中间件配置
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// 静态文件服务 - 前端页面
app.use(express.static('public'));

// 路由
app.use('/api', apiRoutes);

// 根路径 - 返回前端页面
app.get('/', (req, res) => {
    res.sendFile(__dirname + '/public/index.html');
});

// 错误处理中间件
app.use((err, req, res, next) => {
    console.error(err.stack);
    res.status(500).json({
        error: 'Something went wrong!'
    });
});

// 404 处理
app.use((req, res) => {
    res.status(404).json({
        error: 'Route not found'
    });
});

// 初始化 WhatsApp 客户端
async function startApplication() {
    try {
        console.log('🚀 正在启动 WhatsApp API 服务...');

        // 启动服务器 (先启动服务器，防止初始化卡住导致无法访问网页)
        server.listen(config.PORT, () => {
            console.log(`✅ 服务已在端口 ${config.PORT} 上运行`);
            console.log(`🔐 API 密钥: ${config.API_KEY}`);
        }).on('error', (err) => {
            if (err.code === 'EADDRINUSE') {
                console.error(`❌ 端口 ${config.PORT} 已被占用。`);
                console.error(`💡 请运行以下命令杀死占用端口的进程:`);
                console.error(`   lsof -i :${config.PORT} | grep LISTEN | awk '{print $2}' | xargs kill -9`);
                process.exit(1);
            } else {
                console.error('❌ 服务器启动出错:', err);
            }
        });

        // 异步初始化 WhatsApp 客户端
        initializeClient().then(async () => {
            // 初始化成功后，加载并恢复定时任务
            const { restoreCronJobs } = require('./src/services/whatsappClient');
            await restoreCronJobs();
        }).catch(error => {
            console.error('❌ 初始 WhatsApp 客户端失败，将在 10 秒后重试:', error.message);
            setTimeout(initializeClient, 10000);
        });

        // WebSocket 连接处理
        io.on('connection', async (socket) => {
            console.log('👥 发现新客户端通过 WebSocket 连接');

            // 添加到连接管理器
            addSocket(socket);

            try {
                // 获取当前 WhatsApp 状态
                const state = await require('./src/services/whatsappClient').getSystemState();

                // 发送初始状态
                socket.emit('system_status', {
                    connected: state.isConnected,
                    battery: state.battery,
                    timestamp: new Date()
                });

                // 如果有已存在的二维码且未连接，立即发送给新客户端
                if (state.qrCode && !state.isConnected) {
                    console.log('📤 正在将现有的二维码发送给新连接的客户端');
                    socket.emit('qr', state.qrCode);
                }
            } catch (error) {
                console.error('❌ 向 Socket 发送初始状态时出错:', error);
            }

            // 监听断开连接
            socket.on('disconnect', () => {
                console.log('👋 客户端已断开连接');
                removeSocket(socket);
            });
        });

        // 内存监控定时器
        setInterval(async () => {
            const usage = process.memoryUsage();
            const heapUsedMB = usage.heapUsed / 1024 / 1024;

            console.log(`📊 内存使用情况: ${heapUsedMB.toFixed(2)} MB`);

            // 如果堆内存超过 300MB，重启客户端以释放内存
            if (heapUsedMB > 300) {
                console.log('⚠️ 内存占用过高，正在重启客户端以释放内存...');
                try {
                    await initializeClient();
                } catch (error) {
                    console.error('❌ 由于内存压力重启客户端失败:', error);
                }
            }
        }, 5 * 60 * 1000); // 每5分钟检查一次

    } catch (error) {
        console.error('❌ Failed to start application:', error);
        process.exit(1);
    }
}

// 启动应用
startApplication();

// 处理未捕获的异常
process.on('uncaughtException', (error) => {
    console.error('💥 Uncaught Exception:', error);
});

process.on('unhandledRejection', (reason, promise) => {
    console.error('💥 Unhandled Rejection at:', promise, 'reason:', reason);
});