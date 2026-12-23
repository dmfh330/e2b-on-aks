"use client";

import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import type { ThemedToken } from "shiki/core";
import { Button } from "@/components/ui/button";
import { highlight, type HighlightLang } from "@/lib/client/highlight";

// Read-only code snippet with syntax highlighting and a copy button.
// Renders plain text until the highlighter has loaded; the text is identical, so nothing shifts.
export function CodeBlock({ code, lang, label = lang }: { code: string; lang?: HighlightLang; label?: string }) {
  const [copied, setCopied] = useState(false);
  const [highlighted, setHighlighted] = useState<{ code: string; lang: HighlightLang; tokens: ThemedToken[][] }>();

  useEffect(() => {
    if (!lang) return;
    let active = true;
    highlight(code, lang).then(
      (tokens) => active && setHighlighted({ code, lang, tokens }),
      () => {}, // keep plain text if the highlighter fails to load
    );
    return () => {
      active = false;
    };
  }, [code, lang]);

  // Ignore tokens left over from a previous code / lang until the new ones arrive.
  const tokens = highlighted?.code === code && highlighted.lang === lang ? highlighted.tokens : undefined;

  const copy = () =>
    navigator.clipboard.writeText(code).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => toast.error("Copy failed"),
    );

  return (
    <div className="relative rounded-lg border bg-muted/50">
      {label && <div className="border-b px-3 py-1.5 text-xs text-muted-foreground">{label}</div>}
      <Button
        variant="ghost"
        size="icon-sm"
        className="absolute right-1.5 top-1.5 bg-muted/80 backdrop-blur-sm"
        onClick={copy}
        aria-label={copied ? "Copied" : "Copy to clipboard"}
        title="Copy to clipboard"
      >
        {copied ? <Check /> : <Copy />}
      </Button>
      <pre className="overflow-x-auto p-3 pr-11 font-mono text-xs leading-relaxed">
        <code>
          {tokens
            ? tokens.map((line, i) => (
                <span key={i}>
                  {i > 0 && "\n"}
                  {line.map((t, j) => (
                    <span key={j} className="shiki-token" style={t.htmlStyle as React.CSSProperties}>
                      {t.content}
                    </span>
                  ))}
                </span>
              ))
            : code}
        </code>
      </pre>
    </div>
  );
}
