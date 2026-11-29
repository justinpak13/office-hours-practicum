import { API } from "@koh/api-client";
import {
  AlertType,
  ClosedQuestionStatus,
  LimboQuestionStatus,
  OpenQuestionStatus,
  Question,
  QuestionStatus,
  RephraseQuestionPayload,
} from "@koh/common";
import {
  Check,
  Phone,
  QuestionMark,
  Trash2,
  Undo2,
  X,
  type LucideIcon,
} from "lucide-react";
import React, { ReactElement, ReactNode, useCallback } from "react";
import { toast } from "sonner";
import { useDefaultMessage } from "../../../hooks/useDefaultMessage";
import { useQuestions } from "../../../hooks/useQuestions";
import { useTAInQueueInfo } from "../../../hooks/useTAInQueueInfo";
import {
  BannerDangerButton,
  BannerOrangeButton,
  BannerPrimaryButton,
  CantFindButton,
  FinishHelpingButton,
  RequeueButton,
} from "../Banner";
import { useTeams } from "../../../hooks/useTeams";
import { useHotkeys } from "react-hotkeys-hook";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

const PRORITY_QUEUED_MESSAGE_TEXT =
  "This student has been temporarily removed from the queue. They must select to rejoin the queue and will then be placed in the Priority Queue.";

// A lucide icon in the "anticon" span that Banner's circle buttons centre
function ButtonIcon({ icon: Icon }: { icon: LucideIcon }): ReactElement {
  return (
    <span className="anticon">
      <Icon className="size-[18px]" aria-hidden />
    </span>
  );
}

// Tooltip around a button. The span gets the hover even while the button is
// disabled (antd needed the same span).
function WithTooltip({
  tooltip,
  children,
}: {
  tooltip: ReactNode;
  children: ReactElement;
}): ReactElement {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-block">{children}</span>
      </TooltipTrigger>
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  );
}

// Was antd Popconfirm: the button asks "Are you sure…" with No / Yes.
// confirmDataCy goes on Yes, which the Cypress tests click.
function ConfirmButton({
  tooltip,
  title,
  confirmDataCy,
  onConfirm,
  children,
}: {
  tooltip: ReactNode;
  title: string;
  confirmDataCy: string;
  onConfirm: () => void | Promise<void>;
  children: ReactElement;
}): ReactElement {
  return (
    <AlertDialog>
      <WithTooltip tooltip={tooltip}>
        <AlertDialogTrigger asChild>{children}</AlertDialogTrigger>
      </WithTooltip>
      <AlertDialogContent
        // There's no description, only the title; this tells Radix so
        aria-describedby={undefined}
        // Don't move focus back to the button on close: that reopened its
        // tooltip, which then stayed open
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>No</AlertDialogCancel>
          <AlertDialogAction data-cy={confirmDataCy} onClick={onConfirm}>
            Yes
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default function TAQueueDetailButtons({
  courseId,
  queueId,
  question,
  hasUnresolvedRephraseAlert,
}: {
  courseId: number;
  queueId: number;
  question: Question;
  hasUnresolvedRephraseAlert: boolean;
}): ReactElement {
  const defaultMessage = useDefaultMessage();
  const { mutateQuestions } = useQuestions(queueId);

  const changeStatus = useCallback(
    async (status: QuestionStatus) => {
      await API.questions.update(question.id, { status });
      mutateQuestions();
    },
    [question.id, mutateQuestions]
  );
  const { isCheckedIn, isHelping } = useTAInQueueInfo(queueId);

  const openTeams = useTeams(queueId, question.creator.email, defaultMessage);

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const sendRephraseAlert = async () => {
    const payload: RephraseQuestionPayload = {
      queueId,
      questionId: question.id,
      courseId,
    };
    try {
      await API.alerts.create({
        alertType: AlertType.REPHRASE_QUESTION,
        courseId,
        payload,
        targetUserId: question.creator.id,
      });
      await mutateQuestions();
      toast.success("Successfully asked student to rephrase their question.");
    } catch (e) {
      //If the ta creates an alert that already exists the error is caught and nothing happens
    }
  };

  const helpStudent = () => {
    changeStatus(OpenQuestionStatus.Helping);
    openTeams();
  };
  const deleteQuestion = async () => {
    await changeStatus(
      question.status === OpenQuestionStatus.Drafting
        ? ClosedQuestionStatus.DeletedDraft
        : LimboQuestionStatus.TADeleted
    );
    await API.questions.notify(question.id);
  };

  useHotkeys(
    "shift+d",
    () => {
      if (isCheckedIn) {
        deleteQuestion();
      }
    },
    [question]
  );

  if (question.status === OpenQuestionStatus.Helping) {
    return (
      <>
        <ConfirmButton
          tooltip="Requeue Student"
          title="Are you sure you want to send this student back to the queue?"
          confirmDataCy="requeue-confirm"
          onConfirm={async () => {
            toast.success(PRORITY_QUEUED_MESSAGE_TEXT, { duration: 2000 });
            await changeStatus(LimboQuestionStatus.ReQueueing);
          }}
        >
          <RequeueButton
            aria-label="Requeue student"
            icon={<ButtonIcon icon={Undo2} />}
            data-cy="requeue-student-button"
          />
        </ConfirmButton>
        <ConfirmButton
          tooltip="Can't Find"
          title="Are you sure you can't find this student?"
          confirmDataCy="cant-find-confirm"
          onConfirm={async () => {
            toast.success(PRORITY_QUEUED_MESSAGE_TEXT, { duration: 2000 });
            await changeStatus(LimboQuestionStatus.CantFind);
            await API.questions.notify(question.id);
          }}
        >
          <CantFindButton
            shape="circle"
            aria-label="Can't find student"
            icon={<ButtonIcon icon={X} />}
            data-cy="cant-find-button"
          />
        </ConfirmButton>
        <WithTooltip tooltip="Finish Helping">
          <FinishHelpingButton
            aria-label="Finish helping"
            icon={<ButtonIcon icon={Check} />}
            onClick={() => changeStatus(ClosedQuestionStatus.Resolved)}
            data-cy="finish-helping-button"
          />
        </WithTooltip>
      </>
    );
  } else {
    const [canHelp, helpTooltip] = ((): [boolean, string] => {
      if (!isCheckedIn) {
        return [false, "You must check in to help students!"];
      } else if (isHelping) {
        return [false, "You are already helping a student"];
      } else {
        return [true, "Help Student"];
      }
    })();
    const [canRephrase, rephraseTooltip] = ((): [boolean, string] => {
      if (!isCheckedIn) {
        return [
          false,
          "You must check in to ask this student to rephrase their question",
        ];
      } else if (hasUnresolvedRephraseAlert) {
        return [
          false,
          "The student has already been asked to rephrase their question",
        ];
      } else if (question.status === OpenQuestionStatus.Drafting) {
        return [
          false,
          "The student must finish drafting before they can be asked to rephrase their question",
        ];
      } else {
        return [true, "Ask the student to add more detail to their question"];
      }
    })();
    return (
      <>
        {/* Disabled until checked in: the dialog can't open then, and the
            tooltip says why */}
        <ConfirmButton
          tooltip={
            isCheckedIn
              ? "Remove From Queue"
              : "You must check in to remove students from the queue"
          }
          title="Are you sure you want to delete this question from the queue?"
          confirmDataCy="remove-from-queue-confirm"
          onConfirm={async () => {
            await deleteQuestion();
          }}
        >
          <BannerDangerButton
            shape="circle"
            aria-label="Remove from queue"
            icon={<ButtonIcon icon={Trash2} />}
            data-cy="remove-from-queue"
            disabled={!isCheckedIn}
          />
        </ConfirmButton>
        <WithTooltip tooltip={rephraseTooltip}>
          <BannerOrangeButton
            shape="circle"
            aria-label="Ask to rephrase"
            icon={<ButtonIcon icon={QuestionMark} />}
            onClick={sendRephraseAlert}
            data-cy="request-rephrase-question"
            disabled={!canRephrase}
          />
        </WithTooltip>
        <WithTooltip tooltip={helpTooltip}>
          <BannerPrimaryButton
            aria-label="Help student"
            icon={<ButtonIcon icon={Phone} />}
            onClick={() => helpStudent()}
            disabled={!canHelp}
            data-cy="help-student"
          />
        </WithTooltip>
      </>
    );
  }
}
