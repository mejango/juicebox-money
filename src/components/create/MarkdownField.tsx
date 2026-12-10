"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { RICH_CONTENT_CLASS, RichContent } from "@/components/RichContent";
import { applyMarkdown, type MarkdownTool } from "@/lib/markdown-edit";

const TOOLS: [MarkdownTool, string, string, string][] = [
  ["bold", "Bold", "B", "font-bold"],
  ["italic", "Italic", "I", "italic"],
  ["code", "Code", "</>", "font-mono"],
  ["heading", "Heading", "H", "font-semibold"],
  ["link", "Link", "Link", ""],
  ["list", "List", "List", ""],
];

const CHIP =
  "inline-flex min-h-[28px] min-w-[28px] items-center justify-center rounded-md border border-smoke-200 px-2 text-xs text-smoke-700 transition-colors hover:border-smoke-400 hover:text-ink disabled:opacity-60";

/**
 * A markdown textarea with formatting buttons and a preview. The preview is the
 * project page's own renderer, so it shows what the page will show.
 */
export function MarkdownField({
  id,
  value,
  onChange,
  onImages,
  disabled,
  placeholder,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  /** Image files pasted or dropped onto the textarea. Without it, pastes and drops behave natively. */
  onImages?: (files: File[], target: HTMLTextAreaElement) => void;
  disabled: boolean;
  placeholder: string;
}) {
  const [preview, setPreview] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const selection = useRef<[number, number] | null>(null);
  const scrollTop = useRef(0);

  // A toolbar edit replaces the value; put the selection back once React has written it.
  useLayoutEffect(() => {
    if (!selection.current || !field.current) return;
    field.current.focus();
    field.current.setSelectionRange(...selection.current);
    // Writing a new value scrolls a long textarea to its end; keep the writer where they were.
    field.current.scrollTop = scrollTop.current;
    selection.current = null;
  }, [value]);

  const apply = (tool: MarkdownTool) => {
    const target = field.current;
    if (!target) return;
    const edit = applyMarkdown(value, target.selectionStart, target.selectionEnd, tool);
    selection.current = [edit.start, edit.end];
    scrollTop.current = target.scrollTop;
    onChange(edit.value);
  };

  const images = (files: File[]) =>
    !!onImages && files.some((file) => file.type.startsWith("image/"));

  return (
    <div className="mt-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {(["Write", "Preview"] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            aria-pressed={preview === (mode === "Preview")}
            onClick={() => setPreview(mode === "Preview")}
            className={`${CHIP} ${
              preview === (mode === "Preview") ? "border-smoke-400 bg-smoke-100 text-ink" : ""
            }`}
          >
            {mode}
          </button>
        ))}
        {preview ? null : (
          <span className="ml-auto flex flex-wrap gap-1.5">
            {TOOLS.map(([tool, label, text, style]) => (
              <button
                key={tool}
                type="button"
                aria-label={label}
                title={label}
                disabled={disabled}
                onClick={() => apply(tool)}
                className={`${CHIP} ${style}`}
              >
                {text}
              </button>
            ))}
          </span>
        )}
      </div>
      {preview ? (
        <div className="input-well mt-1.5 min-h-[112px] px-4 py-3">
          {value.trim() ? (
            <RichContent
              html={value}
              fallback={value.split(/\n{2,}/)}
              className={RICH_CONTENT_CLASS}
            />
          ) : (
            <p className="text-sm text-smoke-500">Nothing to preview.</p>
          )}
        </div>
      ) : (
        <textarea
          id={id}
          ref={field}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onPaste={(e) => {
            const files = Array.from(e.clipboardData?.files ?? []);
            if (images(files)) {
              e.preventDefault();
              onImages?.(files, e.currentTarget);
            }
          }}
          onDragOver={(e) => onImages && e.preventDefault()}
          onDrop={(e) => {
            const files = Array.from(e.dataTransfer?.files ?? []);
            if (images(files)) {
              e.preventDefault();
              onImages?.(files, e.currentTarget);
            }
          }}
          disabled={disabled}
          rows={4}
          placeholder={placeholder}
          className="input-well mt-1.5 resize-y px-4 py-3 text-sm leading-relaxed disabled:opacity-60"
        />
      )}
    </div>
  );
}
