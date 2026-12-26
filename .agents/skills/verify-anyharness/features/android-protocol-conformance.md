# Android 协议一致性

运行 `bun run verify:anyharness --only android-protocol-conformance`。脚本使用本机 JDK、Android SDK 和仓库里的 Gradle Wrapper，执行 `:core:protocol:test :core:data:test :app:testDebugUnitTest`。协议与数据测试使用 [Shared 样例](../../../../shared/fixtures)。

Gradle 退出 0 后，场景自动调用[结果读取脚本](../../../../scripts/android-test-results.ts)，按任务核对 `build/test-results` 下的 JUnit XML。分别记录协议、数据 debug、数据 release 和应用 debug 四项的通过、失败、错误和跳过数量。两种数据构建可能执行相同用例，分别报告，避免重复计入独立用例总数。

任一任务缺报告、套件重复、计数与用例不一致、没有通过项或存在失败与错误时，场景失败。跳过项单列。终端保留 Gradle 输出，可据此区分本次执行与复用已有结果。

## 可选模拟器验证

上述场景只涉及 JVM 测试。需要验证手机界面时，按[指定模拟器运行界面测试](../../../../android/README.md#指定一台测试模拟器)编译应用与测试 APK，在 `bun run --silent verify:emulator` 后用 `--serial` 和 `--avd` 指定专用实例。`--install` 会覆盖安装两个包，已有匹配构建时可省略。用 `--class` 选择部分测试时，记录选择范围、实际通过数和退出码。

仅编译通过、仅启动应用或遇到测试进程超时，均不能计作界面测试通过。失败提示中的最近一次进程退出原因可能早于本轮。此命令不连接实体手机，不代表实际局域网或 HTTPS 下载已经验证。
