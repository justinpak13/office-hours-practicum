import { API } from "@koh/api-client";
import { ERROR_MESSAGES, OpenQuestionStatus } from "@koh/common";
import { QuestionStatusKeys, Role } from "@koh/common";
import React, { ReactElement, ReactNode, useState } from "react";
import { toast } from "sonner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import styled from "styled-components";
import { useCourse } from "../../../hooks/useCourse";
import { useProfile } from "../../../hooks/useProfile";
import { useQuestions } from "../../../hooks/useQuestions";
import { useQueue } from "../../../hooks/useQueue";
import { useRoleInCourse } from "../../../hooks/useRoleInCourse";
import { useTAInQueueInfo } from "../../../hooks/useTAInQueueInfo";
import TACheckinButton from "../../Today/TACheckinButton";
import {
  QueueInfoColumn,
  QueueInfoColumnButton,
} from "../QueueListSharedComponents";
import { EditQueueModal } from "./EditQueueModal";
import TAQueueListDetail from "./TAQueueListDetail";
import { useTeams } from "../../../hooks/useTeams";
import { useDefaultMessage } from "../../../hooks/useDefaultMessage";
import { useHotkeys } from "react-hotkeys-hook";

/**
 * Method to help student and
 * pop open notification if another TA helped at same time (race condition)
 */
async function onHelpQuestion(questionId: number): Promise<void> {
  try {
    await API.questions.update(questionId, {
      status: OpenQuestionStatus.Helping,
    });
  } catch (e) {
    if (
      e.response?.status === 401 &&
      e.response?.data?.message ===
        ERROR_MESSAGES.questionController.updateQuestion.otherTAHelping
    ) {
      // Was an antd error notification, shown for 3 seconds
      toast.error("Another TA is currently helping the student", {
        description:
          "This happens when another TA clicks help at the exact same time",
        duration: 3000,
        className: "hide-in-percy",
      });
    }
  }
}

const Container = styled.div`
  flex: 1;
  display: flex;
  flex-direction: column;
  @media (min-width: 650px) {
    flex-direction: row;
  }
`;

const HelpNextButton = styled(QueueInfoColumnButton)`
  color: white;
  background: #2a9187;
  &:hover,
  &:focus {
    color: white;
    background: #39aca1;
  }
`;

const EditQueueButton = styled(QueueInfoColumnButton)`
  color: var(--oh-heading);
`;

const MiddleSpacer = styled.div`
  margin-left: 20px;
`;

// Like antd's Tooltip with title={false}: no tooltip when there's nothing to
// say. The block span gets the hover even while the full-width button inside
// is disabled.
function OptionalTooltip({
  tooltip,
  children,
}: {
  tooltip: ReactNode;
  children: ReactElement;
}): ReactElement {
  if (!tooltip) {
    return children;
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="block">{children}</span>
      </TooltipTrigger>
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  );
}

interface TAQueueProps {
  qid: number;
  courseId: number;
}

export default function TAQueue({ qid, courseId }: TAQueueProps): ReactElement {
  const user = useProfile();
  const role = useRoleInCourse(courseId);
  const { queue } = useQueue(qid);

  const { questions, mutateQuestions } = useQuestions(qid);

  const { isCheckedIn, isHelping } = useTAInQueueInfo(qid);

  const [queueSettingsModal, setQueueSettingsModal] = useState(false);

  const { course } = useCourse(courseId);
  const staffCheckedIntoAnotherQueue = course?.queues.some(
    (q) =>
      q.id !== qid &&
      q.staffList.some((staffMember) => staffMember.id === user?.id)
  );

  const nextQuestion =
    questions?.priorityQueue[0] || // gets the first item of priority queue if it exists
    questions?.queue?.find(
      (question) => question.status === QuestionStatusKeys.Queued
    );
  const defaultMessage = useDefaultMessage();
  const openTeams = useTeams(qid, nextQuestion?.creator.email, defaultMessage);

  const helpNext = async () => {
    await onHelpQuestion(nextQuestion.id);
    mutateQuestions();
    openTeams();
  };

  useHotkeys(
    "shift+h",
    () => {
      if (isCheckedIn && nextQuestion && !isHelping) {
        helpNext();
      }
    },
    [isCheckedIn, nextQuestion, isHelping, qid, defaultMessage]
  );

  // TODO: figure out tooltips
  if (queue) {
    return (
      <>
        <Container>
          <QueueInfoColumn
            queueId={qid}
            isStaff={true}
            buttons={
              <>
                <EditQueueButton
                  data-cy="editQueue"
                  onClick={() => setQueueSettingsModal(true)}
                >
                  Edit Queue Details
                </EditQueueButton>
                <OptionalTooltip
                  tooltip={
                    !isCheckedIn && "You must check in to help students!"
                  }
                >
                  <HelpNextButton
                    onClick={helpNext}
                    disabled={!isCheckedIn || !nextQuestion || isHelping}
                    data-cy="help-next"
                  >
                    Help Next
                  </HelpNextButton>
                </OptionalTooltip>

                <div style={{ marginBottom: "12px" }}>
                  <OptionalTooltip
                    tooltip={
                      queue.isDisabled && "Cannot check into a disabled queue!"
                    }
                  >
                    <TACheckinButton
                      courseId={courseId}
                      room={queue?.room}
                      disabled={
                        staffCheckedIntoAnotherQueue ||
                        isHelping ||
                        (queue.isProfessorQueue && role !== Role.PROFESSOR) ||
                        queue.isDisabled
                      }
                      state={isCheckedIn ? "CheckedIn" : "CheckedOut"}
                      block
                    />
                  </OptionalTooltip>
                </div>
              </>
            }
          />
          <MiddleSpacer />
          {user && questions && (
            <TAQueueListDetail queueId={qid} courseId={courseId} />
          )}
        </Container>
        <EditQueueModal
          queueId={qid}
          visible={queueSettingsModal}
          onClose={() => setQueueSettingsModal(false)}
        />
      </>
    );
  } else {
    return <div />;
  }
}
