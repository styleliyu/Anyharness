# AnyHarness 文档中心（README）

- **最近更新**：2026-12-01
- **仓库模式**：纯本地 Git 仓库（`main` 为当前开发主线，`archive/v0.3.0-pi` 为旧版完整快照，`base/hapi-upstream` 为上游分叉基线）

> **致开发者与协作 Agent（渐进式披露入口）**  
> 本项目以 **[v0.4.0 EXECUTION.md](versions/v0.4.0/EXECUTION.md)** 作为代码实现的第一权威标准。  
> 执行具体阶段任务时，请**先只读取 `EXECUTION.md` 当前激活阶段**，再按其中标注的章节锚点（如 `PRD.md#FR-3`、`DESIGN.md#RL`）按需精读对应片段，切勿一次性通读全部历史与跨阶段细节；阶段验收完成后可按交接快照释放过程记忆。

---

## 1. 核心文档地图

| 层级 | 文档 | 单一职责说明 |
|---|---|---|
| **第一执行标准** | [v0.4.0 EXECUTION（分阶段执行与门禁）](versions/v0.4.0/EXECUTION.md) | 阶段拆解、每步精确引用的 PRD/DESIGN 切片索引、阶段收尾门禁（Exit Gate）、上下文裁剪交接区、最终发布签收表 |
| **当版需求规格** | [v0.4.0 PRD（功能/非功能需求与验收）](versions/v0.4.0/PRD.md) | 背景与 Goals/Non-Goals、`FR` 功能需求、`NFR` 非功能需求（延迟/可靠性/带宽/安全/可观测性）、可验证验收标准 |
| **当版技术设计** | [v0.4.0 DESIGN（架构、红线与手机 UI）](versions/v0.4.0/DESIGN.md) | `RL` 技术设计红线、方案权衡（Trade-offs）、底层解耦与热更新、多 CLI 弹性适配、手机主界面与五态灵动岛交互设计 |
| **长期项目总纲** | [PRODUCT（项目宪章）](PRODUCT.md) · [ROADMAP（版本与分支治理）](ROADMAP.md) | 长期使命、四端职责边界、核心取舍原因、本地 Git 分支规范与延后清单 |
| **视觉参考资产** | [灵动岛五态设计稿](design/) | 近透明灰黑玻璃视觉基准（`five-states-v2.png`、`interaction-v3.png`、`navigation-menu-v3.png`、`composer-menu-v2.png`） |

---

## 2. 历史归档（只读参考，不作为当前实现依据）

- **v0.3.0（Pi 链路首次开工与恢复测试版）**：[PRD](versions/v0.3.0/PRD.md) · [DESIGN](versions/v0.3.0/DESIGN.md) · [EXECUTION](versions/v0.3.0/EXECUTION.md) · [TEST-GUIDE](versions/v0.3.0/TEST-GUIDE.md)
- **v0.2.0（受管 Pi 多模型与多成员探索归档）**：[PRD](versions/v0.2.0/PRD.md) · [DESIGN](versions/v0.2.0/DESIGN.md) · [EXECUTION](versions/v0.2.0/EXECUTION.md) · [BRIDGES](versions/v0.2.0/BRIDGES.md) · [API-CONTRACT](versions/v0.2.0/API-CONTRACT.md) · [MOBILE-UI](versions/v0.2.0/MOBILE-UI.md)
- **首版交付（2026-11-06）**：[PRD](history/2026-11-06-initial-delivery/PRD.md) · [DESIGN](history/2026-11-06-initial-delivery/DESIGN.md) · [EXECUTION](history/2026-11-06-initial-delivery/EXECUTION.md)
