"use client";

import { buildScriptStylePromptSnapshot, getScriptStyle, SCRIPT_STYLE_PRESETS } from "@storyreel/core/src/schemas/scriptStyle";
import type { ScriptStyleId } from "@storyreel/core/src/schemas/scriptStyle";

export function ScriptStylePicker({
  value,
  onChange,
  languageCode = "my-MM",
  storytellingV2 = true,
  disabled = false,
}: {
  value: ScriptStyleId;
  onChange: (value: ScriptStyleId) => void;
  languageCode?: string;
  storytellingV2?: boolean;
  disabled?: boolean;
}) {
  const selected = getScriptStyle(value);
  return (
    <section className="script-style-picker" aria-label="Narration style settings">
      <label className="field">
        Narration style
        <select value={value} onChange={(event) => onChange(event.target.value as ScriptStyleId)} disabled={disabled}>
          {SCRIPT_STYLE_PRESETS.map((style) => (
            <option key={style.id} value={style.id}>{style.label}</option>
          ))}
        </select>
        <span className="field-hint">{selected.description}</span>
      </label>
      <details className="script-style-snapshot">
        <summary>View prompt snapshot for {selected.label}</summary>
        <p>This exact style block is included when the scene script is generated.</p>
        <pre>{buildScriptStylePromptSnapshot(value, languageCode, storytellingV2)}</pre>
      </details>
    </section>
  );
}
