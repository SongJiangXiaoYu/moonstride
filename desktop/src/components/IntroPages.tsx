/**
 * 介绍 / 空态页（Agents · 定时 · 远程）：
 * 只做真实的能力说明与空态，不放假按钮、不放占位数据。
 */

function IntroPage({
  title,
  lead,
  sections,
}: {
  title: string;
  lead: string;
  sections: Array<{ head: string; body: string }>;
}) {
  return (
    <section className="page intro-page">
      <header className="page-head">
        <h1 className="page-title">{title}</h1>
        <p className="page-sub">{lead}</p>
      </header>
      <div className="intro-sections">
        {sections.map((s) => (
          <div key={s.head} className="intro-section">
            <h2 className="intro-head">{s.head}</h2>
            <p className="intro-body">{s.body}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

export function AgentsPage() {
  return (
    <IntroPage
      title="Agents"
      lead="智能体 / 子代理 · 能力说明（暂未开放编排）"
      sections={[
        {
          head: '现在能做什么',
          body: 'Moonstride 内核以单会话智能体执行任务：规划（计划卡）、调用工具（文件 / 命令 / 检索）、沉淀记忆与技能。危险操作会请求人工审批，回合可随时中断。',
        },
        {
          head: '子代理编排（规划中）',
          body: '未来可把一个任务拆给多个专职子代理并行执行（代码、检索、文档各自独立上下文），由主智能体汇总。当前版本尚不支持派发子代理——这里不提供假入口，开放后会在此出现真实的编排面板。',
        },
        {
          head: '与「定时」的关系',
          body: '定时任务触发后即以普通会话执行，可以在控制中心 attach、pause、kill，与其他任务一致。',
        },
      ]}
    />
  );
}

export function SchedulePage() {
  return (
    <IntroPage
      title="定时面板"
      lead="即将上线 · 计划任务与触发器"
      sections={[
        {
          head: '这个页面将提供什么',
          body: '按 cron 表达式或固定间隔自动发起任务（如「每天 09:00 汇总昨日运行记录」），生成的会话会出现在控制中心与运行记录中，附带来源标记「来自定时任务」。',
        },
        {
          head: '当前状态',
          body: '内核尚未提供 schedule/* 契约方法，因此本页暂为空态。协议扩展落地后无需改动此处的数据通路即可接入。',
        },
      ]}
    />
  );
}

export function RemotePage() {
  return (
    <IntroPage
      title="远程"
      lead="即将上线 · 多设备与远程内核"
      sections={[
        {
          head: '现在的连接方式',
          body: '桌面端与内核同机运行（配对码换 token，本地 HTTP + SSE）。手机端可通过二维码配对查看与审批。',
        },
        {
          head: '规划中的远程访问',
          body: '跨网络连接远程内核、多端同步会话、TLS 加固鉴权。当前版本未开放远程连接——配对 / 二维码面板仍可用于局域网内的手机接入。',
        },
      ]}
    />
  );
}
