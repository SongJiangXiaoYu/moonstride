import logoMark from '../assets/logo-mark.png';
/**
 * 配对 / 二维码：6 位配对码 + QR（npm `qrcode`）编码
 * moonstride://<host>:<port>?token=… + 连接状态。
 * PairContent = 可内嵌正文（设置目的地「用户中心」tab）；PairPanel = 浮层包装。
 */
import { useEffect, useMemo, useState } from 'react';
import { toDataURL } from 'qrcode';
import { moonstrideLink, pairAndConnect } from '@moonstride/shared';
import { useApp } from '../state/store';
import { BASE_URL, IS_MOCK, loadToken, saveToken } from '../rpc/client';

export function PairContent() {
  const { connection, isMock, applyToken } = useApp();
  const [code, setCode] = useState('');
  const [status, setStatus] = useState<string>('');
  const [qr, setQr] = useState('');

  const { host, port, token } = useMemo(() => {
    try {
      const u = new URL(BASE_URL);
      return {
        host: u.hostname,
        port: u.port ? parseInt(u.port, 10) : 47820,
        token: loadToken() || (IS_MOCK ? 'mock-token-preview' : ''),
      };
    } catch {
      return { host: '127.0.0.1', port: 47820, token: loadToken() };
    }
  }, []);

  const link = moonstrideLink(host, port, token);

  useEffect(() => {
    let alive = true;
    toDataURL(link, { width: 220, margin: 1, color: { dark: '#070908', light: '#FFFFFF' } })
      .then((url) => {
        if (alive) setQr(url);
      })
      .catch(() => {
        if (alive) setQr('');
      });
    return () => {
      alive = false;
    };
  }, [link]);

  const doPair = async () => {
    const c = code.trim();
    if (!/^\d{6}$/.test(c)) {
      setStatus('请输入 6 位数字配对码');
      return;
    }
    setStatus('配对中…');
    try {
      if (IS_MOCK) {
        // offline preview: simulate a successful pairing
        saveToken('mock-token-preview');
        setStatus('MOCK 模式：已模拟配对成功');
        return;
      }
      const res = await pairAndConnect(BASE_URL, c);
      // pairAndConnect 内建的连接只用于验证配对码；token 必须应用到主客户端并立即重连，
      // 否则主客户端的 SSE 重连循环仍持旧（空）token，界面卡「重连中」，需刷新页面才恢复（实测 bug）。
      res.client.disconnect();
      await applyToken(res.token);
      setStatus(`配对成功 · 端口 ${res.port} · token 已保存`);
    } catch (err) {
      setStatus(`配对失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div className="pair-body">
      <div className="pair-qr">
        {qr ? <img src={qr} alt="moonstride pairing QR" width={220} height={220} /> : <div className="qr-placeholder">二维码生成中…</div>}
        <div className="pair-link mono">{link.length > 48 ? link.slice(0, 45) + '…' : link}</div>
      </div>

      <div className="pair-form">
        <p className="pair-hint">
          手机端扫码或输入 <code>{link.replace(/token=.*/, 'token=…')}</code> 即可接入本机内核网关。
        </p>
        <label className="field">
          <span className="field-label">6 位配对码（由内核显示，10 分钟有效）</span>
          <input
            className="field-input pair-code mono"
            value={code}
            inputMode="numeric"
            maxLength={6}
            placeholder="000000"
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void doPair();
            }}
          />
        </label>
        <button className="btn btn-primary btn-block" onClick={() => void doPair()}>
          连接
        </button>
        <div className={`pair-status conn-${connection}`}>
          连接状态：{connection === 'open' ? '已连接' : connection === 'reconnecting' ? '重连中' : connection === 'connecting' ? '连接中' : '未连接'}
          {isMock ? '（MOCK 离线预览）' : ''}
        </div>
        {status ? <div className="pair-status">{status}</div> : null}
      </div>
    </div>
  );
}

export function PairPanel() {
  const { setPairOpen } = useApp();
  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" onClick={() => setPairOpen(false)}>
      <div className="modal-card pair-card" onClick={(e) => e.stopPropagation()}>
        <div className="pair-logo">
          <img src={logoMark} alt="" width={22} height={22} draggable={false} />
          <span>Moonstride</span>
        </div>
        <h3>配对 / 二维码</h3>
        <PairContent />
        <div className="modal-actions">
          <button className="btn btn-ghost" onClick={() => setPairOpen(false)}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
