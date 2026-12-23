# 八分钟 · 答辩提词与排练助手

> 数智小组 zjw · 桌面端（Windows / Electron）

把「我怕讲超时」变成「我知道我 7 分 42 秒能讲完」。

一款给答辩、汇报、试讲用的排练工具：**按页计时 → 悬浮提词 → 自动复盘**。
它不是普通的提词器——会记录你每一页讲多久、哪一页撑爆了、下次该改哪里。

![编辑与撤销](docs/screenshots/z5-undo.png)

---

## 下载（免安装）

- **直接下载**：[bafen-v1.0.0.zip](https://github.com/Dongshuiz/shuzhi-xiaozu-zjw/releases/download/v1.0.0/bafen-v1.0.0.zip)（139 MB，解压即用）
- **或者双击 `install.bat`**：自动拉取最新版，解压到桌面并启动
- 解压后双击 `八分钟.exe`；首次也可以点 `启动（首次请用这个）.bat`
- 所有版本：[Releases](https://github.com/Dongshuiz/shuzhi-xiaozu-zjw/releases)

> 需要 Windows 10/11 64 位；动画放映需本机装有 PowerPoint 或 WPS。

---

## 功能

### 讲稿与文稿库
- 导入 PPT（自动提取每页标题与正文，或把图片当放映素材）或粘贴纯文本讲稿
- 文稿库：多文件夹分类、多份文稿、回收站、启动干净（不带出上次内容）
- **逐页编辑**：改标题 / 正文自动保存；按光标位置**拆页**；相邻两页**合并**；**单页目标时长**单独设定
- **撤销 / 重做**：最多 30 步，覆盖拆页、合并、删页、改字、AI 改写
- 每份文稿会记住对应的 PPT 文件路径，重新打开后仍可「Office 放映」

### 放映联动
- 调用 **PowerPoint / WPS 原生放映**，动画、切换、视频原样播放
- 只读取当前页码，不干预播放；翻页响应约 110ms
- 支持翻页笔（`PageUp` / `PageDown`）与方向键、空格
- **暂停**会同时冻结主界面与浮窗计时
- 在 PowerPoint 里按 `Esc` 退出放映，应用会自动结束排练并生成报告

### 悬浮提词窗
- 本页倒计时 + 本页讲稿（可滚动查看全文）
- 任意位置拖动；颜色、透明度可调
- 关掉后 `Ctrl+Alt+P` 随时叫回
- 双屏时幻灯片走投影，浮窗留在本机

### 复盘报告
- 总时长 / 目标 / 偏差、逐页用时柱状图（白线为预算）、超时页清单
- **多轮对比**：同一份稿子最近 5 次，哪一页反复超时
- 导出**图片**或 **PDF**

### AI 辅助（可选）
- 在设置里填写接口地址、模型名、API Key（默认 DeepSeek）
- **AI 重写本页**：按这一页 PPT 内容生成口语讲稿
- **AI 删句**：对超时页指出可删掉的那一句
- 不填 Key 也能完整使用，所有计时与统计都是本地计算

---

## 截图

| 排练中 | 复盘报告 |
|---|---|
| ![run](docs/screenshots/d2-run.png) | ![report](docs/screenshots/d3-report.png) |

| 逐页编辑 + 撤销按钮 | 悬浮提词窗 |
|---|---|
| ![editor](docs/screenshots/z6-undo-btn.png) | ![prompt](docs/screenshots/d5-prompt.png) |

---

## 运行

需要 Node.js + pnpm（或 npm）。

```bash
cd desktop
pnpm install
pnpm exec electron .
```

> 动画放映需要本机安装 Microsoft Office（PowerPoint）或 WPS 演示；没有 Office 时可用应用内放映（静态图）。

---

## 目录结构

```
desktop/
  main.js            主进程：窗口、IPC、PowerPoint 联动
  preload.js         预加载：暴露 window.desk
  pptx.js            读取 .pptx（zip + xml）提取每页文字
  renderer/
    index.html       主界面
    app.js / app.css 全部业务逻辑与样式
    prompt.html/js   悬浮提词窗
    proj.html/js     演讲者放映窗口
  tools/
    show.ps1         调 PowerPoint / WPS 放映并轮询页码
    stop.ps1         结束放映并清理进程
docs/                演示文稿与截图
使用说明.md           给使用者的完整操作说明
```

---

## 使用说明

详见 [使用说明.md](使用说明.md)（放映流程、文稿库、回收站、浮窗热键、投影与扩展说明等）。

---

## 已知边界

- 单屏（一体机 / 复制模式）下无法隐藏浮窗
- 动画放映依赖本机安装 Office 或 WPS
- WPS 分支已实现，尚未在真机验证
- 手机联动（单屏教室的替代方案）规划中，未实现

## License

MIT
