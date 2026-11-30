import { Question, RephraseQuestionPayload } from "@koh/common";
import { useWindowWidth } from "@react-hook/window-size";
import { ArrowLeft, CircleHelp } from "lucide-react";
import Link from "next/link";
import React, { ReactElement, useEffect, useRef, useState } from "react";
import styled from "styled-components";
import { useProfile } from "../../../hooks/useProfile";
import { useQuestions } from "../../../hooks/useQuestions";
import { SettingsOptions } from "../../Settings/SettingsPage";
import EmptyGroupList from "./QuestionGrouping/EmptyGroupList";
import TAGroupDetail from "./QuestionGrouping/TAGroupDetail";
import TAQueueDetail from "./TAQueueDetail";
import TAQueueListSection from "./TAQueueListSection";
import { useHotkeys } from "react-hotkeys-hook";
import { useLocalStorage } from "../../../hooks/useLocalStorage";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

// The min screen width at which the list and detail become side-by-side
const SPLIT_DETAIL_BKPT = 900;

const Container = styled.div`
  flex: 1;

  background: var(--oh-surface);
  border: 1px solid var(--oh-border-gray);
  margin-bottom: 30px;

  @media (min-width: ${SPLIT_DETAIL_BKPT}px) {
    border: none;
    border-left: 1px solid var(--oh-border-gray);
    margin-bottom: 0px;
    display: flex;
    flex-direction: row;
    min-height: calc(
      100vh - 46px - 67px
    ); // - (height of footer) - (height of navbar)
  }
`;

const List = styled.div`
  @media (min-width: ${SPLIT_DETAIL_BKPT}px) {
    width: 320px;
    overflow-y: scroll;
  }
`;

const Detail = styled.div`
  border-left: 1px solid var(--oh-border-gray);
  border-right: 1px solid var(--oh-border-gray);
  flex: 1;
  @media (min-width: ${SPLIT_DETAIL_BKPT}px) {
    overflow-y: scroll;
  }
`;

const BackToQueue = styled.div`
  height: 40px;
  display: flex;
  align-items: center;
  padding-left: 12px;
  color: var(--oh-link);
  cursor: pointer;
`;

function playNewStudentSound() {
  try {
    const ctx = new (window.AudioContext ||
      (window as any).webkitAudioContext)();
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.connect(gain);
    gain.connect(ctx.destination);
    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(880, ctx.currentTime);
    gain.gain.setValueAtTime(0.3, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
    oscillator.start(ctx.currentTime);
    oscillator.stop(ctx.currentTime + 0.4);
    oscillator.onended = () => ctx.close();
  } catch (e) {
    // AudioContext not supported
  }
}

/**
 * List and detail panel of the TA queue
 */
export default function TAQueueListDetail({
  queueId,
  courseId,
}: {
  queueId: number;
  courseId: number;
}): ReactElement {
  const user = useProfile();
  const [selectedQuestionId, setSelectedQuestionId] = useState<number>(null);
  const { questions } = useQuestions(queueId);
  const [isGrouping, setIsGrouping] = useState<boolean>(false);
  const isSideBySide = useWindowWidth() >= SPLIT_DETAIL_BKPT;

  const onSelectQuestion = (qId: number) => {
    setSelectedQuestionId(qId);
    setIsGrouping(false);
  };
  const helpingQuestions = questions?.questionsGettingHelp?.filter(
    (q) => q.taHelped.id === user.id
  );
  const myGroup = questions?.groups.find(
    (group) => group.creator.id === user.id
  );
  const groupedQuestions = myGroup ? myGroup.questions : [];
  const allQuestionsList: Question[] = questions
    ? [
        ...helpingQuestions,
        ...questions.queue,
        ...questions.priorityQueue,
        ...questions.groups.flatMap((e) => e.questions),
      ]
    : [];
  const selectedQuestion = allQuestionsList.find(
    (q) => q.id === selectedQuestionId
  );
  const navigateQuestions = (isUp: boolean) => {
    const priorityAndWaitingQuestionIds = [
      ...questions.priorityQueue,
      ...questions.queue,
    ].map((question) => question.id);
    const numOfQuestions = priorityAndWaitingQuestionIds.length;
    if (numOfQuestions > 0) {
      setSelectedQuestionId((prevId) => {
        const addMinus = isUp ? -1 : 1;
        const qIdIndex = priorityAndWaitingQuestionIds.indexOf(prevId);
        const modulusMagic =
          (((qIdIndex + addMinus) % numOfQuestions) + numOfQuestions) %
          numOfQuestions;
        return priorityAndWaitingQuestionIds[prevId ? modulusMagic : 0];
      });
    }
  };

  useHotkeys("up", () => navigateQuestions(true), [questions]);
  useHotkeys("down", () => navigateQuestions(false), [questions]);
  // Sound + browser notification when a new student joins the queue
  const [soundEnabled] = useLocalStorage<boolean>(
    "ta-queue-sound-enabled",
    true
  );
  const prevWaitingCountRef = useRef<number | null>(null);
  const totalWaiting = questions
    ? questions.queue.length + questions.priorityQueue.length
    : null;
  useEffect(() => {
    if (totalWaiting === null) return;
    if (
      prevWaitingCountRef.current !== null &&
      totalWaiting > prevWaitingCountRef.current
    ) {
      if (soundEnabled) playNewStudentSound();
      try {
        if (
          typeof window !== "undefined" &&
          "Notification" in window &&
          Notification.permission === "granted"
        ) {
          new Notification("Khoury Office Hours", {
            body: `A student joined the queue (${totalWaiting} waiting)`,
            icon: "/favicon.ico",
          });
        }
      } catch (e) {
        // Notification API not supported
      }
    }
    prevWaitingCountRef.current = totalWaiting;
    // soundEnabled is listed too (react-hooks lint). Toggling it re-runs this
    // with the same count, so it never plays a sound by itself.
  }, [totalWaiting, soundEnabled]);

  const hasUnresolvedRephraseAlert = questions?.unresolvedAlerts
    ?.map((payload) => (payload as RephraseQuestionPayload).questionId)
    .includes(selectedQuestionId);
  // set currentQuestion to null if it no longer exists in the queue
  if (selectedQuestionId && !selectedQuestion) {
    onSelectQuestion(null);
  }
  // set current question to first helping question if none is selected (used when help next is clicked)
  if (!selectedQuestionId && helpingQuestions.length) {
    onSelectQuestion(helpingQuestions[0].id);
  }

  if (!questions) {
    // Was antd <Skeleton />: a title bar and three text lines
    return (
      <div className="w-full space-y-4 p-4">
        <Skeleton className="h-4 w-[38%]" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-[61%]" />
      </div>
    );
  }

  if (allQuestionsList.length === 0) {
    return (
      <EmptyQueueInfo>
        <NoQuestionsText>There are no questions in the queue</NoQuestionsText>
        {!user.desktopNotifsEnabled && (
          <NotifReminderButton courseId={courseId} />
        )}
      </EmptyQueueInfo>
    );
  }
  const list = (
    <List>
      <div data-cy="list-helping">
        <TAQueueListSection
          title={"Currently Helping"}
          questions={helpingQuestions}
          onClickQuestion={onSelectQuestion}
          selectedQuestionId={selectedQuestionId}
        />
      </div>
      <div data-cy="list-group">
        <TAQueueListSection
          title="Group Students"
          questions={groupedQuestions}
          onClickQuestion={() => {
            setIsGrouping(true);
            setSelectedQuestionId(null);
          }}
          collapsible
          emptyDisplay={
            <EmptyGroupList
              onClick={() => {
                setIsGrouping(true);
                setSelectedQuestionId(null);
              }}
            />
          }
        />
      </div>
      <div data-cy="list-priority">
        <TAQueueListSection
          title={
            <span>
              <Tooltip>
                <TooltipTrigger asChild>
                  <CircleHelp
                    className="mr-2 inline size-4 align-[-0.125em]"
                    aria-label="About the priority queue"
                  />
                </TooltipTrigger>
                <TooltipContent className="max-w-[250px]">
                  Students in the priority queue were at the top of the queue
                  before for some reason (e.g. they were at the top but AFK, or
                  a TA helped them previously, and then hit &apos;requeue
                  student.&apos; You should communicate with your fellow staff
                  members to prioritize these students first.
                </TooltipContent>
              </Tooltip>
              Priority Queue
            </span>
          }
          questions={questions.priorityQueue}
          onClickQuestion={onSelectQuestion}
          selectedQuestionId={selectedQuestionId}
          collapsible
        />
      </div>
      <div data-cy="list-queue">
        <TAQueueListSection
          title="Waiting In Line"
          questions={questions.queue}
          onClickQuestion={onSelectQuestion}
          selectedQuestionId={selectedQuestionId}
          collapsible
          showNumbers
        />
      </div>
    </List>
  );
  const detail = (
    <Detail>
      {selectedQuestion && (
        <TAQueueDetail
          courseId={courseId}
          queueId={queueId}
          question={selectedQuestion}
          hasUnresolvedRephraseAlert={hasUnresolvedRephraseAlert}
        />
      )}
      {isGrouping && (
        <TAGroupDetail
          courseId={courseId}
          queueId={queueId}
          groupCreator={user}
        />
      )}
    </Detail>
  );

  if (isSideBySide) {
    return (
      <Container>
        {list}
        {detail}
      </Container>
    );
  } else if (selectedQuestionId) {
    return (
      <Container>
        <BackToQueue onClick={() => onSelectQuestion(null)}>
          <span>
            <ArrowLeft
              className="inline size-3.5 align-[-0.125em]"
              aria-hidden
            />
            {" Back To Queue"}
          </span>
        </BackToQueue>
        {detail}
      </Container>
    );
  } else {
    return <Container>{list}</Container>;
  }
}

const EmptyQueueInfo = styled.div`
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  margin-top: 30px;
`;

const NoQuestionsText = styled.div`
  font-weight: 500;
  font-size: 24px;
  color: var(--oh-heading);
`;

function NotifReminderButton({ courseId }: { courseId: number }) {
  return (
    <>
      <Link
        href={{
          pathname: "/settings",
          query: { cid: courseId, defaultPage: SettingsOptions.NOTIFICATIONS },
        }}
      >
        {/* Same size as the antd button it replaces: 32px tall, 6px corners */}
        <Button
          variant="outline"
          className="mt-4 h-8 rounded-[6px] bg-oh-surface px-[15px] font-normal"
        >
          Sign Up for Notifications
        </Button>
      </Link>
    </>
  );
}
