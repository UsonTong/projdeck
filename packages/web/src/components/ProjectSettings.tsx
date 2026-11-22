import type { AgentKind, ProjectView } from "@projdeck/shared";
import { ArchiveIcon, Trash2Icon } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { api } from "../api.ts";
import { AgentIcon } from "./AgentIcon.tsx";
import { confirmDialog } from "./Confirm.tsx";

const fail = (err: unknown) => toast.error((err as Error).message);

/** 项目设置：用对话框代替下拉菜单。 */
export function ProjectSettingsDialog(props: { project: ProjectView; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { project } = props;
  // 项目描述：新建时必填；旧项目没有，先拿备注和文件夹名拟一份草稿，确认后写进 PROJECT.md
  const draft = project.description ?? [project.note, project.name].filter(Boolean).join("：");
  const [description, setDescription] = useState(draft);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (props.open) setDescription(project.description ?? [project.note, project.name].filter(Boolean).join("："));
  }, [props.open, project.description, project.note, project.name]);
  const saveDescription = async () => {
    setSaving(true);
    try {
      await api.updateProject(project.id, { description: description.trim() });
      toast.success("已保存，并更新了项目文件夹里的 PROJECT.md");
    } catch (err) {
      fail(err);
    } finally {
      setSaving(false);
    }
  };

  const archive = async () => {
    const ok = await confirmDialog({
      title: `归档项目「${project.name}」？`,
      description: "项目会移到「归档」里，herdr 中正在运行的会话不受影响。",
      action: "归档",
    });
    if (!ok) return;
    await api.updateProject(project.id, { archived: true }).then(() => props.onOpenChange(false), fail);
  };

  const remove = async () => {
    const ok = await confirmDialog({
      title: `取消登记「${project.name}」？`,
      description: "只是从 projdeck 移除，不会删除文件夹，也不会关闭 herdr 中的会话。",
      action: "取消登记",
      destructive: true,
    });
    if (!ok) return;
    await api.removeProject(project.id).then(() => props.onOpenChange(false), fail);
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{project.name}</DialogTitle>
          <DialogDescription className="font-mono text-xs break-all">{project.path}</DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="project-desc-edit">项目描述{!project.description && "（还没有，下面是按备注拟的草稿，确认后保存）"}</FieldLabel>
            <Textarea id="project-desc-edit" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="几句话说明：这个项目做什么、给谁用、现在做到哪了" />
            <div className="flex items-center justify-between gap-2">
              <FieldDescription>保存后会在项目文件夹里生成或更新 PROJECT.md，并给 CLAUDE.md、AGENTS.md 加上「先读 PROJECT.md、做完留痕」的约定。</FieldDescription>
              <Button size="sm" disabled={saving || description.trim().length < 2 || description.trim() === (project.description ?? "")} onClick={() => void saveDescription()}>
                保存
              </Button>
            </div>
          </Field>
          <Field>
            <FieldLabel>默认 agent</FieldLabel>
            <ToggleGroup
              type="single"
              variant="outline"
              value={project.defaultAgent}
              onValueChange={(v) => v && void api.updateProject(project.id, { defaultAgent: v as AgentKind }).catch(fail)}
              className="grid w-full grid-cols-3"
            >
              <ToggleGroupItem value="claude" className="gap-2">
                <AgentIcon kind="claude" size="xs" />
                Claude
              </ToggleGroupItem>
              <ToggleGroupItem value="codex" className="gap-2">
                <AgentIcon kind="codex" size="xs" />
                Codex
              </ToggleGroupItem>
              <ToggleGroupItem value="pi" className="gap-2">
                <AgentIcon kind="pi" size="xs" />
                Pi
              </ToggleGroupItem>
              <ToggleGroupItem value="agy" className="gap-2">
                <AgentIcon kind="agy" size="xs" />
                Agy
              </ToggleGroupItem>
              <ToggleGroupItem value="agyDesktop" className="gap-2">
                <AgentIcon kind="agyDesktop" size="xs" />
                Agy 桌面
              </ToggleGroupItem>
              <ToggleGroupItem value="harness" className="gap-2">
                <AgentIcon kind="harness" size="xs" />
                DeepSeek
              </ToggleGroupItem>
            </ToggleGroup>
            <FieldDescription>项目标题旁新开会话的图标会把默认 agent 放在前面。</FieldDescription>
          </Field>
          <Field orientation="horizontal">
            <Checkbox
              id={`notify-${project.id}`}
              checked={project.notify !== false}
              onCheckedChange={(v) => void api.updateProject(project.id, { notify: v === true }).catch(fail)}
            />
            <FieldLabel htmlFor={`notify-${project.id}`} className="font-normal">
              推送这个项目的完成 / 需处理通知
            </FieldLabel>
          </Field>
          <Field orientation="horizontal">
            <Checkbox
              id={`nudge-${project.id}`}
              checked={project.nudge !== false}
              onCheckedChange={(v) => void api.updateProject(project.id, { nudge: v === true }).catch(fail)}
            />
            <div className="flex flex-col gap-0.5">
              <FieldLabel htmlFor={`nudge-${project.id}`} className="font-normal">
                做完一轮没更新 PROJECT.md 时，提醒 agent 留痕
              </FieldLabel>
              <FieldDescription>只在做了一阵子、任务记录没动时提醒一次；agent 说无需记录就不再追问。</FieldDescription>
            </div>
          </Field>
        </FieldGroup>
        <DialogFooter className="sm:justify-between">
          <Button variant="outline" onClick={() => void archive()}>
            <ArchiveIcon data-icon="inline-start" />
            归档项目
          </Button>
          <Button variant="destructive" onClick={() => void remove()}>
            <Trash2Icon data-icon="inline-start" />
            取消登记
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
