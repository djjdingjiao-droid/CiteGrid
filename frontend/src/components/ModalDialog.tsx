import { Icon } from "./Icon";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { useI18n } from "../i18n";

interface Props {
  open: boolean;
  title: string;
  width?: string;
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
}

function isPointerOutside(e: PointerEvent, dialog: HTMLDialogElement): boolean {
  const r = dialog.getBoundingClientRect();
  return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
}

/**
 * 原生 `<dialog>` 封装：
 * - 支持 `closedby="any"` 原生轻点关闭
 * - 为尚不支持 `closedBy` 的浏览器提供 pointerdown/pointerup 外部点击回退
 * - 严格同步 React `open` 状态（含 Esc / form[method=dialog] 关闭）
 */
export function ModalDialog({ open, title, width, onClose, footer, children }: Props) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleNativeClose = () => {
      onCloseRef.current();
    };
    dialog.addEventListener("close", handleNativeClose);

    // Light-dismiss fallback for browsers without native <dialog closedby="any">
    let removeFallback: (() => void) | undefined;
    if (typeof HTMLDialogElement !== "undefined" && !("closedBy" in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const onPointerDown = (e: PointerEvent) => {
        pressedOutside = isPointerOutside(e, dialog);
      };
      const onPointerUp = (e: PointerEvent) => {
        if (pressedOutside && isPointerOutside(e, dialog) && dialog.open) {
          dialog.close();
        }
        pressedOutside = false;
      };
      dialog.addEventListener("pointerdown", onPointerDown);
      dialog.addEventListener("pointerup", onPointerUp);
      removeFallback = () => {
        dialog.removeEventListener("pointerdown", onPointerDown);
        dialog.removeEventListener("pointerup", onPointerUp);
      };
    }

    return () => {
      dialog.removeEventListener("close", handleNativeClose);
      removeFallback?.();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="cg-dialog"
      style={width ? { width } : undefined}
      aria-labelledby={titleId}
      {...({ closedby: "any" } as Record<string, string>)}
    >
      <div className="modal-head">
        <h2 id={titleId}>{title}</h2>
        <form method="dialog">
          <button type="submit" className="icon-btn" aria-label={t("modal.close")} title={t("modal.close")}>
            <Icon name="close" />
          </button>
        </form>
      </div>
      <div className="modal-body">{children}</div>
      {footer && <div className="modal-foot">{footer}</div>}
    </dialog>
  );
}
