为我的 neime api 项目开发一个极致精美的多文件门户首页。要求文件严格分离（HTML/CSS/JS 独立），视觉达到顶级科技产品落地页水准，具有强烈的赛博朋克/霓虹数字艺术质感。

## 一、项目与文件结构

项目必须是多文件结构，不允许把所有内容写进一个 HTML：

Home/ 

├── Home.html              # 纯结构，无内嵌样式和逻辑（除 CDN 引入外） 

├── css/ │   

├── main.css            # 设计令牌、CSS 重置、全局布局、字体栈、工具类 │   

├── components.css      # 玻璃卡片、霓虹按钮、导航栏、磁吸按钮、Bento Grid 

│   └── animations.css      # Keyframes、入场动画、悬停光效、呼吸脉冲、文字解码

├── js/ 

│   ├── main.js             # DOM 交互、按钮事件绑定、磁吸效果初始化、滚动监听 

│   ├── three-scene.js      # Three.js 核心：场景、相机、流体 Shader、Bloom 后处理 

│   ├── mouse-tracker.js    # 全局鼠标坐标追踪、平滑插值（供 Shader 和 DOM 共用） 

│   └── ui-animations.js    # GSAP/自定义 stagger 入场、文字解码效果、路径动画 

└── assets/                 # 预留目录（目前无需图片，纯代码生成视觉）

**约束**：HTML 中只允许写 `<link>` 和 `<script type="module">` 引入外部文件，禁止 `<style>` 标签和行内 JS。

## 二、页面信息架构（index.html）

### 1. 悬浮导航（固定顶部，玻璃态）

- 左侧：Logo "neime api"，文字本身带微弱呼吸灯效（text-shadow 脉冲）

- 右侧链接：

  - 文档（/docs）

  - 状态（/status）

  - GitHub（#，占位）

### 2. Hero 区域（100vh）

- 中央标题（上下结构）：

  - 主标题："下一代 API 基础设施"

  - 英文副标题："Next-Gen API Infrastructure"（等宽字体质感）

  - 描述文案："高可用 · 低延迟 · 全模型支持"

- CTA 组：

  - **主按钮**（实心霓虹渐变）："进入控制台" → /dashboard

  - **次按钮**（透明+霓虹边框）："查看文档" → /docs

  - **占位按钮 1**（轮廓霓虹）："AI 智能体" → /chat（未上线，disabled 样式但保留 hover 光效）

  - **占位按钮 2**（轮廓霓虹）："价格方案" → /pricing（预留）

### 3. Bento Grid 功能区（第二屏，id="features"）

使用不规则网格布局（类似 Apple Bento）：

- 大卡片："开发者文档"（/docs）— 带青蓝渐变光晕

- 中卡片："API Playground"（/playground，预留）— 带电光紫光晕

- 小卡片："服务状态"（/status）— 热粉色

- 小卡片："社区"（/community，预留）— 霓虹绿（#39ff14）

### 4. Footer

极简，仅版权与备案占位。

## 三、视觉风格（极致方向）

- **底色**：深空黑 `#020204`，非纯黑，带极微弱蓝紫倾向

- **霓虹色板**：

  - Cyan：`#00f3ff`（主交互色）

  - Violet：`#bc13fe`（强调色）

  - Hot Pink：`#ff006e`（点缀色）

  - Neon Green：`#39ff14`（状态/成功）

- **质感**：

  - Glassmorphism：背景模糊 `backdrop-filter: blur(20px) saturate(180%)`，边框 `rgba(255,255,255,0.08)`

  - 霓虹辉光：所有主按钮和标题需要多层 `box-shadow` / `text-shadow` 模拟 Bloom 效果（外发光+内核发光）

  - 网格/线条：页面可点缀极细的透视网格线（CSS 或 Canvas），营造空间深度



## 四、特效层级与技术要求

### Layer 1: WebGL 背景（three-scene.js）

这是视觉核心，必须做到顶级：

- **技术栈**：Three.js（CDN 引入）+ EffectComposer + UnrealBloomPass

- **主体对象**：一个全屏 Plane，使用自定义 ShaderMaterial

  - Vertex Shader：基于 Simplex Noise 对平面进行 z 轴波纹扭曲（类似流体地形）

  - Fragment Shader：

    - 深色背景上绘制 3-4 层不同速度、不同颜色的流体噪波（Fractal Brownian Motion）

    - 颜色使用 Cyan/Violet/Pink 的混合，高亮区域要"溢出"发光（靠 Bloom Pass 实现）

    - 时间驱动：`u_time`，流动速度极慢（冥想感，非躁动感）

- **鼠标交互**：`u_mouse` 传入归一化鼠标坐标，在 Shader 中产生"空间扭曲"——鼠标像引力透镜，周围的流体会被推开或吸入，移动时有拖尾平滑感（依赖 mouse-tracker.js 的插值）

- **性能**：限制 Pixel Ratio（`Math.min(window.devicePixelRatio, 2)`），确保 60fps

### Layer 2: DOM 交互与动画（main.js + ui-animations.js）

- **入场序列**（页面加载后）：

  1. 背景先渐显（0.5s）

  2. 导航栏从顶部滑入（y: -100% → 0, power3.out）

  3. 标题文字使用"字符解码/乱码扫描"效果（Scramble Text Effect）逐字揭示

  4. 按钮错峰上浮（stagger: 0.1s）

- **磁吸按钮**：所有主要按钮实现鼠标磁吸（Magnetic Button）——鼠标靠近时按钮被轻微吸引向光标方向移动（位移 15-30px，弹簧回弹）

- **自定义光标**（桌面端）：隐藏默认光标，

