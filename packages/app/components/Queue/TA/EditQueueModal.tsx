import { ReactElement, useEffect, useRef } from "react";
import { Controller, useForm } from "react-hook-form";
import styled from "styled-components";
import { API } from "@koh/api-client";
import { useQueue } from "../../../hooks/useQueue";
import { UpdateQueueParams } from "@koh/common";
import { pick } from "lodash";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

// Same border as the antd TextArea it replaces
const NotesInput = styled(Textarea)`
  border-radius: 6px;
  border: 1px solid var(--oh-border-input);
`;

interface EditQueueModalProps {
  queueId: number;
  visible: boolean;
  onClose: () => void;
}

type EditQueueValues = { notes: string; allowQuestions: boolean };

// antd's form label: 32px line, normal weight, then ":" and a gap
const labelClass =
  "shrink-0 text-sm font-normal leading-8 after:ml-0.5 after:mr-2 after:content-[':']";

export function EditQueueModal({
  queueId,
  visible,
  onClose,
}: EditQueueModalProps): ReactElement {
  const { queue, mutateQueue } = useQueue(queueId);
  // The antd form had no validation rules, so no schema is needed here
  const form = useForm<EditQueueValues>({
    defaultValues: { notes: "", allowQuestions: true },
  });

  // Fill the form from the queue when the popup opens, and only then: the
  // queue refreshes in the background, which mustn't wipe what's being typed.
  // Notes can be null.
  const filledForThisOpen = useRef(false);
  useEffect(() => {
    if (visible && queue && !filledForThisOpen.current) {
      form.reset({
        notes: queue.notes ?? "",
        allowQuestions: queue.allowQuestions,
      });
      filledForThisOpen.current = true;
    }
    if (!visible) {
      filledForThisOpen.current = false;
    }
  }, [visible, queue, form]);

  const editQueue = async (updateQueue: UpdateQueueParams) => {
    const newQueue = { ...queue, ...updateQueue };
    mutateQueue(newQueue, false);
    await API.queues.update(
      newQueue.id,
      pick(newQueue, ["notes", "allowQuestions"])
    );
    mutateQueue();
  };

  const onSubmit = form.handleSubmit(async (values) => {
    await editQueue(values);
    onClose();
  });

  return (
    // Was an antd Modal with OK / Cancel
    <Dialog open={visible} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        data-cy="edit-queue-modal"
        className="max-w-[520px]"
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>Edit Queue Details</DialogTitle>
        </DialogHeader>
        {queue && (
          // OK sits outside the form, so Enter in the notes adds a new line
          // instead of saving (as with the antd form)
          // antd's horizontal form: "Label:" on the left, the field beside it
          <form className="space-y-6" onSubmit={(e) => e.preventDefault()}>
            <div className="flex items-start">
              <Label htmlFor="edit-queue-notes" className={labelClass}>
                Queue Notes
              </Label>
              <Controller
                control={form.control}
                name="notes"
                render={({ field }) => (
                  <NotesInput
                    id="edit-queue-notes"
                    data-cy="queue-notes-input"
                    rows={2}
                    // antd's 2-row TextArea: 52px (22px lines, 4px padding)
                    className="h-[52px] min-h-[52px] flex-1 px-[11px] py-1 leading-[22px]"
                    {...field}
                  />
                )}
              />
            </div>
            <div className="flex items-center">
              <Label htmlFor="edit-queue-allow" className={labelClass}>
                Allow New Questions
              </Label>
              <Controller
                control={form.control}
                name="allowQuestions"
                render={({ field }) => (
                  <Switch
                    id="edit-queue-allow"
                    data-cy="allow-questions-toggle"
                    checked={field.value}
                    onCheckedChange={field.onChange}
                  />
                )}
              />
            </div>
          </form>
        )}
        <DialogFooter className="max-sm:gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            data-cy="edit-queue-submit"
            onClick={onSubmit}
            disabled={form.formState.isSubmitting}
          >
            OK
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
