/**
 * 用户中心：账号信息、连接状态、配对 / 二维码（PairContent 内嵌）、provider 计数。
 * 由首页头像进入（view = 'user'）；设置页不再包含本板块。
 */
import { useApp } from '../state/store';
import { PairContent } from './PairPanel';

export function UserCenterPage() {
  const { health, connection, isMock, baseUrl, setView } = useApp();
  return (
    <section className="page settings-page">
      <div className="page-head">
        <h1>用户中心</h1>
        <button className="btn btn-ghost btn-sm lift" onClick={() => setView('home')}>
          返回首页
        </button>
      </div>

      <div className="card settings-section">
        <h3>账号</h3>
        <div className="about-grid">
          <div className="about-row">
            <span>工作账号</span>
            <b className="mono">本地工作区</b>
          </div>
          <div className="about-row">
            <span>连接状态</span>
            <b className="mono">
              {connection === 'open'
                ? '已连接'
                : connection === 'reconnecting'
                  ? '重连中'
                  : connection === 'connecting'
                    ? '连接中'
                    : '未连接'}
              {isMock ? '（MOCK 离线预览）' : ''}
            </b>
          </div>
          <div className="about-row">
            <span>网关地址</span>
            <b className="mono">{baseUrl}</b>
          </div>
          <div className="about-row">
            <span>Provider</span>
            <b className="mono">
              {health ? `${health.providers.filter((p) => p.configured).length}/${health.providers.length} 已配置` : '—'}
            </b>
          </div>
        </div>
      </div>

      <div className="card settings-section">
        <h3>配对设备</h3>
        <p className="settings-hint">用手机扫描二维码或输入链接，接入本机内核。配对码 10 分钟内有效，且仅能使用一次。</p>
        <PairContent />
      </div>
    </section>
  );
}
