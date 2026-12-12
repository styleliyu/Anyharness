# 工作台设计

## focus

Hub 已提供 SessionSummary。Windows 主进程读取整组摘要，用 pendingRequestsCount 计数，保留 pendingRequestKinds 和 lifecycleState。工作目录和就绪检查共用读取逻辑。归档、离线窗口不产生待处理提醒。手机使用现有摘要和本地筛选，待处理优先于思考中。窗口数与请求数分别标注。

默认主题使用纸白、墨绿与赤陶。标题、状态选择、Agent 筛选和内容分层。手机在底部保留主要操作。桌面保留四项导航，连接页突出下一步，目录操作与窗口信息分行。

## rl-all

保留命名空间和权限边界、版本单调性、路径沙箱、凭据脱敏、配对失效规则和托盘行为。沿用现有 REST、SSE、Socket.IO、Compose 和 Electron。不得改写归档或用户更新安装代码。只用隔离目录和自建模拟器实例测试。
