import { useEffect, useRef } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { getAuth } from '@/lib/api';

const API_BASE = import.meta.env.VITE_API_BASE || 'http://localhost:3000';

interface Props {
  deviceId: string;
  deviceName: string;
  onClose: () => void;
}

/**
 * Web terminal: xterm.js ↔ WebSocket (/api/terminal) ↔ SSH shell on the router.
 * The gateway enforces auth, tenant scope, session caps, idle timeout and
 * records everything; this component is a thin pipe.
 */
export default function TerminalModal({ deviceId, deviceName, onClose }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const termRef = useRef<Terminal | null>(null);

  useEffect(() => {
    if (!hostRef.current) return;

    const term = new Terminal({
      fontFamily: 'Consolas, Menlo, monospace',
      fontSize: 13,
      cursorBlink: true,
      theme: { background: '#111827' },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(hostRef.current);
    fit.fit();
    termRef.current = term;

    const auth = getAuth();
    const proto = API_BASE.startsWith('https') ? 'wss' : 'ws';
    const base = API_BASE.replace(/^http/, '');
    const ws = new WebSocket(
      `${proto}://${base.replace(/^\/\//, '')}/api/terminal?deviceId=${encodeURIComponent(deviceId)}&token=${encodeURIComponent(auth?.token || '')}`
    );
    wsRef.current = ws;

    ws.onopen = () => {
      term.writeln(`\x1b[36mConnecting to ${deviceName}… (session recorded, idle timeout applies)\x1b[0m`);
      ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'output') term.write(msg.data);
        else if (msg.type === 'info') term.writeln(`\x1b[33m[info] ${msg.message}\x1b[0m`);
        else if (msg.type === 'closed') {
          term.writeln(`\x1b[31m[session closed: ${msg.reason}]\x1b[0m`);
          ws.close();
        }
      } catch { /* ignore malformed frames */ }
    };
    ws.onclose = () => term.writeln('\r\n\x1b[90m— disconnected —\x1b[0m');
    ws.onerror = () => term.writeln('\x1b[31mWebSocket error — is the API reachable?\x1b[0m');

    const inputDisp = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'input', data }));
    });

    const onResize = () => {
      fit.fit();
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      }
    };
    window.addEventListener('resize', onResize);

    return () => {
      window.removeEventListener('resize', onResize);
      inputDisp.dispose();
      try { ws.close(); } catch { /* noop */ }
      term.dispose();
    };
  }, [deviceId, deviceName]);

  return (
    <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
      <div className="bg-gray-900 rounded-xl shadow-2xl w-full max-w-5xl flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-4 py-2 bg-gray-800 text-gray-200">
          <span className="font-mono text-sm">SSH terminal — {deviceName}</span>
          <button onClick={onClose} className="text-gray-400 hover:text-white text-sm px-2">✕ close</button>
        </div>
        <div ref={hostRef} className="h-[70vh] p-2" />
        <div className="px-4 py-2 text-[11px] text-gray-500 bg-gray-800">
          All input and output is recorded for audit. Sessions close automatically when idle.
        </div>
      </div>
    </div>
  );
}
