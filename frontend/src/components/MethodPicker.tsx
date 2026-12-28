import { useI18n } from "../i18n";
import { modelLabel, type ModelAccess } from "../smartRequest";
import type { Method } from "../typesV2";

interface Props {
  value: Method;
  onChange?: (method: Method) => void;
  model: ModelAccess;
  fixed: boolean;
  disabled?: boolean;
  maximum?: number;
  readRemote?: boolean;
}
export function MethodPicker({ value, onChange, model, fixed, disabled, maximum, readRemote }: Props) {
  const zh = useI18n().lang === "zh";
  const label = modelLabel(model.config);
  const local = zh ? "固定区域" : "Fixed areas";
  const smart = zh ? "智能提取" : "Smart extraction";
  return (
    <div className="method-picker">
      {onChange && fixed && model.enabled ? (
        <label>
          {zh ? "提取方式" : "Method"}
          <select
            className="select-control select-compact"
            value={value}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value as Method)}
          >
            <option value="fixed">{local}</option>
            <option value="smart">{smart}</option>
          </select>
        </label>
      ) : (
        <strong>{value === "smart" ? smart : local}</strong>
      )}
      {value === "fixed" ? (
        <span>
          {readRemote
            ? zh
              ? "使用已有外部 OCR 文字，不再发送"
              : "Uses existing external OCR text locally"
            : zh
              ? "仅在本机处理"
              : "On this device"}
        </span>
      ) : label ? (
        <>
          <span>{label}</span>
          {maximum != null && (
            <small>
              {zh
                ? "发送所需文字、位置和字段说明。长表按页或整行分批，最多 " + maximum + " 次请求，可能计费。"
                : "Sends relevant text, positions and field definitions. Up to " +
                  maximum +
                  " requests in page or row batches. Charges may apply."}
            </small>
          )}
        </>
      ) : (
        <button className="inline-action" disabled={disabled} onClick={model.setup}>
          {zh ? "配置模型…" : "Set up a model…"}
        </button>
      )}
    </div>
  );
}
