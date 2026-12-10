# Android 协议一致性

运行 `bun run verify:anyharness --only android-protocol-conformance`。脚本执行 Gradle `:core:protocol:test :core:data:test :app:testDebugUnitTest`，并从仓库读取 `shared/fixtures`。测试使用本机的 JDK 与 Android SDK。

Gradle 原始输出保留在同一份终端日志中。需要细分计数时，读取三个模块 `build/test-results` 下对应任务的 JUnit XML。此场景验证 JVM 协议、数据与 App 单测。安装和真机交互需要单独验证。
