import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { copyText } from "@/lib/clipboard.ts";
import { cn } from "@/lib/utils";

/** 复制按钮（和 Claude 客户端一样：点一下复制，图标变成对勾，1.5 秒后恢复）。text 可以是函数，点的时候才取。 */
export function CopyButton(props: { text: string | (() => string); label?: string; className?: string }) {
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const click = async () => {
    const text = typeof props.text === "function" ? props.text() : props.text;
    if (await copyText(text)) {
      setDone(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setDone(false), 1500);
    } else toast.error("复制失败");
  };
  const label = done ? "已复制" : (props.label ?? "复制");
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => void click()}
      className={cn("inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground [&_svg]:size-3.5", done && "text-status-done", props.className)}
    >
      {done ? <CheckIcon /> : <CopyIcon />}
    </button>
  );
}
