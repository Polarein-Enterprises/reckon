"use client";

import { useCallback, useState } from "react";
import { updateWorkspaceSettings } from "@/server/actions/workspace";
import type { SettingsPatch, WorkspaceSettingsViewDTO } from "@/server/services/workspace";
import { useToast } from "@/components/ui/Toast";

type Settings = WorkspaceSettingsViewDTO["settings"];

/**
 * Optimistic settings: the new value shows at once, the action runs, and a failure puts the old value
 * back with the server's reason in an error toast. `message` is the specific success toast ("Stale after 7 days").
 */
export function useSettingsSave(initial: { name: string; settings: Settings }) {
  const toast = useToast();
  const [name, setName] = useState(initial.name);
  const [settings, setSettings] = useState(initial.settings);
  const [pending, setPending] = useState(0);

  const save = useCallback(
    async (patch: SettingsPatch, message: string): Promise<boolean> => {
      const { name: nextName, ...rest } = patch;
      // Roll back only the keys this save changed, so a failure doesn't undo another save that went through.
      const undo = Object.fromEntries(Object.keys(rest).map((k) => [k, settings[k as keyof Settings]])) as Partial<Settings>;
      const rollback = () => {
        if (nextName !== undefined) setName(name);
        setSettings((s) => ({ ...s, ...undo }));
      };
      if (nextName !== undefined) setName(nextName);
      setSettings((s) => ({ ...s, ...rest }));
      setPending((n) => n + 1);
      try {
        const r = await updateWorkspaceSettings(patch);
        if (!r.ok) {
          rollback();
          toast.show({ message: r.error.message, tone: "error" });
          return false;
        }
        toast.show({ message });
        return true;
      } catch {
        rollback();
        toast.show({ message: "Could not reach the server. Nothing was saved.", tone: "error" });
        return false;
      } finally {
        setPending((n) => n - 1);
      }
    },
    [name, settings, toast],
  );

  return { name, settings, save, saving: pending > 0 };
}
