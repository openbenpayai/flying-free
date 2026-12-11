/**
 * 访问令牌引导：本机服务回了 401（没带令牌 / 令牌不对）时弹出来。
 *
 * 桌面端（Electron）由主进程经 preload 注入令牌，不会走到这里；这条路径给
 * `npm run server` + 浏览器 的用法：启动时终端打印了带 `?token=` 的地址，
 * 直接打开它就行，或者把令牌粘到这里。
 */
import { useEffect, useState, type JSX } from "react";
import { IconKey } from "../common/icons.tsx";
import { setUnauthorizedHandler } from "../store/api.ts";
import { setToken } from "../store/token.ts";

export const TokenGate = (): JSX.Element => {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");

  useEffect(() => {
    setUnauthorizedHandler(() => setOpen(true));
    return () => setUnauthorizedHandler(undefined);
  }, []);

  const save = (): void => {
    if (!value.trim()) return;
    setToken(value);
    // 令牌要进每一条 fetch / SSE / 预览 URL，重新加载最省事也最不容易漏
    window.location.reload();
  };

  return (
    <div className={`sheet${open ? " is-open" : ""}`} id="tokenGate" role="dialog" aria-modal="true" aria-labelledby="tokenGateTitle">
      <div className="sheet-backdrop" />
      <form
        className="gate-card"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <span className="gate-icon">
          <IconKey size={22} />
        </span>
        <b id="tokenGateTitle">需要访问令牌</b>
        <p>
          本机服务要求访问令牌。启动服务的终端里打印了带 <code>?token=</code> 的地址，直接打开它即可；也可以把令牌粘在这里。
        </p>
        <div className="field is-wide" style={{ width: "100%" }}>
          <label htmlFor="tokenGateInput">访问令牌</label>
          <input
            id="tokenGateInput"
            type="text"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            autoFocus
          />
        </div>
        <button className="btn btn-primary btn-lg" type="submit" disabled={!value.trim()}>
          保存并重新加载
        </button>
      </form>
    </div>
  );
};
