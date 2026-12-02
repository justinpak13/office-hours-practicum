import { Ban, Megaphone } from "lucide-react";
import Linkify from "react-linkify";
import Link from "next/link";
import { useRouter } from "next/router";
import React, { ReactElement, ReactNode, useState } from "react";
import styled from "styled-components";
import { QueuePartial } from "../../../common/index";
import { KOHAvatar } from "../common/SelfAvatar";
import { queueButtonBase } from "../Queue/queueButtonStyles";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

type QueueCard = {
  queue: QueuePartial;
  isTA: boolean;
  updateQueueNotes: (queue: QueuePartial, queueNotes: string) => Promise<void>;
};

// The card was an antd Card (title + extra in a coloured head, 24px body).
// These rebuild antd's Card CSS so the Today page looks the same.
const PaddedCard = styled.div`
  position: relative;
  margin-top: 32px;
  margin-bottom: 25px;
  font-size: 14px;
  line-height: 1.5715;
  color: var(--oh-text);
  background: var(--oh-surface);
  border: 1px solid var(--oh-border-light);
  border-radius: 6px;
  box-shadow: 0px 2px 8px rgba(0, 0, 0, 0.15);
`;

const CardHead = styled.div<{ $background: string }>`
  display: flex;
  align-items: center;
  min-height: 48px;
  margin-bottom: -1px;
  padding: 0 24px;
  color: #ffffff;
  font-weight: 500;
  font-size: 16px;
  background: ${({ $background }) => $background};
  border-bottom: 1px solid var(--oh-border-light);
  border-radius: 6px 6px 0 0;
`;

const CardTitle = styled.div`
  flex: 1;
  padding: 16px 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
`;

const CardExtra = styled.div`
  margin-left: auto;
  padding: 16px 0;
  font-weight: normal;
  font-size: 14px;
`;

const CardBody = styled.div`
  padding: 24px;
`;

const HeaderDiv = styled.div`
  font-size: 18px;
  color: var(--oh-heading);
`;

const QueueInfoRow = styled.div`
  display: flex;
  flex-direction: row;
  justify-content: space-between;
`;

const RightQueueInfoRow = styled.div`
  display: flex;
  flex-direction: row;
  align-items: center;
`;

// Was an antd vertical Space (align end, 16px gap)
const RightQueueInfoStack = styled.div`
  display: inline-flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 16px;
`;

const QueueInfoTags = styled.div`
  display: flex;
`;

// antd's Tag: blue for "Professor Queue", red (error) for "Not Accepting"
const Tag = styled.span`
  display: inline-block;
  height: auto;
  padding: 0 7px;
  font-size: 12px;
  line-height: 20px;
  white-space: nowrap;
  border: 1px solid;
  border-radius: 2px;
`;
const BlueTag = styled(Tag)`
  color: var(--oh-link-active);
  background: var(--oh-blue-bg);
  border-color: var(--oh-blue-border);
`;
const ErrorTag = styled(Tag)`
  color: var(--oh-red);
  background: var(--oh-red-bg);
  border-color: var(--oh-red-border);
  & > svg + span {
    margin-left: 7px;
  }
`;

const QuestionNumberSpan = styled.span`
  font-size: 24px;
`;

const QueueSizeSpan = styled.span`
  font-size: 18px;
`;

const HeaderText = styled.div`
  font-size: 14px;
  line-height: 22px;
  font-weight: 600;
  color: var(--oh-text-faint);
  font-variant: small-caps;
  margin-bottom: 8px;
`;

// antd's large buttons (40px), without antd: the same styles as the queue
// page's buttons (queueButtonStyles)
const LargeButton = styled.button.attrs({ type: "button" })`
  ${queueButtonBase}
  height: 40px;
  padding: 6.4px 15px;
  font-size: 16px;
  border-radius: 2px;
`;

const OpenQueueButton = styled(LargeButton)`
  color: var(--oh-text-secondary);
  border-radius: 6px;
  font-weight: 500;
  font-size: 14px;
  margin-left: 16px;
`;

const EditNotesButton = styled(LargeButton)`
  border-radius: 6px;
  font-size: 14px;
  font-weight: 500;
`;

const SaveButton = styled(LargeButton)`
  background: #2a9187;
  border-radius: 6px;
  color: white;
  font-weight: 500;
  font-size: 14px;
`;

const NotesDiv = styled.div`
  display: flex;
  flex-direction: row;
  flex-grow: 1;
  margin: 10px 10px auto 0;
`;

const RightQueueNotesRow = styled.div`
  display: flex;
`;

// antd's TextArea (2 rows, 54px) with the card's border
const NotesInput = styled(Textarea)`
  width: 100%;
  height: 54px;
  min-height: 54px;
  padding: 4px 11px;
  font-size: 14px;
  line-height: 1.5715;
  border-radius: 6px;
  border: 1px solid var(--oh-border-input);
  margin: auto 0px auto 10px;
`;

const Notes = styled.div`
  overflow-wrap: break-word;
  white-space: pre-wrap;
`;

const StyledKOHAvatar = styled(KOHAvatar)`
  margin-right: 25px;
  margin-top: 10px;
`;

// antd Row justify="space-between" align="middle"
const CardRow = styled.div<{ $align?: string }>`
  display: flex;
  flex-flow: row wrap;
  min-width: 0;
  justify-content: space-between;
  align-items: ${({ $align }) => $align ?? "center"};
`;

const QueueCardButtonRow = styled.div`
  display: flex;
  flex-flow: row wrap;
  min-width: 0;
  padding-top: 10px;
`;

// antd's horizontal Divider, with the card's margins
const QueueCardDivider = styled.div`
  display: flex;
  clear: both;
  width: 100%;
  min-width: 100%;
  margin-top: 12px;
  margin-bottom: 0;
  border-top: 1px solid var(--oh-divider);
`;

// antd icons were 1em tall, sitting a little below the text's middle
const inlineIcon = "inline size-[1em] align-[-0.125em]";

function WithTooltip({
  tooltip,
  children,
}: {
  tooltip: ReactNode;
  children: ReactElement;
}): ReactElement {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  );
}

const QueueCard = ({
  queue,
  isTA,
  updateQueueNotes,
}: QueueCard): ReactElement => {
  const [editingNotes, setEditingNotes] = useState(false);
  const [updatedNotes, setUpdatedNotes] = useState(queue.notes);
  const router = useRouter();
  const { cid } = router.query;

  const staffList = queue.staffList;

  const handleUpdate = () => {
    setEditingNotes(false);
    updateQueueNotes(queue, updatedNotes);
  };

  return (
    <PaddedCard className={"open-queue-card"}>
      <CardHead
        $background={queue.isOpen ? "var(--oh-navy)" : "var(--oh-navy-closed)"}
      >
        <CardTitle>
          <span>{queue.room} </span>
        </CardTitle>
        <CardExtra>
          <span>
            <QueueSizeSpan>{queue.queueSize}</QueueSizeSpan> in queue
          </span>
        </CardExtra>
      </CardHead>
      <CardBody>
        <QueueInfoRow>
          <HeaderDiv>
            <QuestionNumberSpan>{queue.staffList.length}</QuestionNumberSpan>{" "}
            staff checked in
          </HeaderDiv>
          <RightQueueInfoRow>
            <RightQueueInfoStack>
              <QueueInfoTags>
                {queue?.isProfessorQueue && <BlueTag>Professor Queue</BlueTag>}
                {queue.isOpen && !queue.allowQuestions && (
                  <WithTooltip tooltip="This queue is no longer accepting questions">
                    <ErrorTag
                      data-cy="not-accepting-questions"
                      style={{ margin: "0px 0px 0px 8px" }}
                    >
                      <Ban className={inlineIcon} aria-hidden />
                      <span>Not Accepting Questions</span>
                    </ErrorTag>
                  </WithTooltip>
                )}
              </QueueInfoTags>
              <Link
                href="/course/[cid]/queue/[qid]"
                as={`/course/${cid}/queue/${queue.id}`}
              >
                <OpenQueueButton data-cy="open-queue-button">
                  <span>Open Queue</span>
                </OpenQueueButton>
              </Link>
            </RightQueueInfoStack>
          </RightQueueInfoRow>
        </QueueInfoRow>
        {
          staffList.length > 1 && (
            <HeaderText>checked-in staff</HeaderText>
          ) /*todo: add better text*/
        }

        <CardRow>
          <div>
            {staffList.map((staffMember) => (
              <WithTooltip key={staffMember.id} tooltip={staffMember.name}>
                <StyledKOHAvatar
                  size={96}
                  name={staffMember.name}
                  photoURL={staffMember.photoURL}
                />
              </WithTooltip>
            ))}
          </div>
          <QueueCardDivider />
          {editingNotes ? (
            <NotesDiv>
              <NotesInput
                rows={2}
                value={updatedNotes ?? ""}
                onChange={(e) => setUpdatedNotes(e.target.value)}
                data-cy="edit-notes-input"
              />
            </NotesDiv>
          ) : queue.notes ? (
            <div>
              <Linkify
                componentDecorator={(decoratedHref, decoratedText, key) => (
                  <a
                    target="_blank"
                    rel="noopener noreferrer"
                    href={decoratedHref}
                    key={key}
                  >
                    {decoratedText}
                  </a>
                )}
              >
                <Notes>
                  <Megaphone className={inlineIcon} aria-hidden />{" "}
                  <i>{queue.notes}</i>
                </Notes>
              </Linkify>
            </div>
          ) : (
            <div>
              <i> no notes provided</i>
            </div>
          )}
          <RightQueueNotesRow>
            {editingNotes && (
              <SaveButton onClick={handleUpdate} data-cy="save-notes-button">
                <span>Save Changes</span>
              </SaveButton>
            )}
            {!editingNotes && (
              <QueueCardButtonRow>
                {isTA && (
                  <EditNotesButton
                    data-cy="edit-notes-button"
                    onClick={() => {
                      setEditingNotes(true);
                    }}
                  >
                    <span>Edit Notes</span>
                  </EditNotesButton>
                )}
              </QueueCardButtonRow>
            )}
          </RightQueueNotesRow>
        </CardRow>
      </CardBody>
    </PaddedCard>
  );
};

export default QueueCard;

// Was antd Skeleton pieces: a title line in the head, a title and a large
// button, a 96px round avatar, the divider, then a notes line and a button
export function QueueCardSkeleton(): ReactElement {
  return (
    <PaddedCard className={"open-queue-card"}>
      <CardHead $background="var(--oh-navy)">
        {/* antd's one-line paragraph: 61% wide, with 16px under it */}
        <CardTitle>
          <div className="pb-4">
            <Skeleton className="h-4 w-[61%] rounded-none bg-[rgba(190,190,190,0.2)]" />
          </div>
        </CardTitle>
      </CardHead>
      <CardBody>
        <QueueInfoRow>
          {/* 38% of the space left of the button, like antd's title */}
          <div className="flex-1">
            <Skeleton className="h-4 w-[38%] rounded-none bg-[rgba(190,190,190,0.2)]" />
          </div>
          <Skeleton className="h-10 w-20 rounded-sm bg-[rgba(190,190,190,0.2)]" />
        </QueueInfoRow>
        <Skeleton className="size-24 rounded-full bg-[rgba(190,190,190,0.2)]" />
        <QueueCardDivider />
        <CardRow $align="flex-end">
          {/* antd: a 61% line inside a 60%-wide skeleton */}
          <Skeleton className="mb-[14px] h-4 w-[36.6%] rounded-none bg-[rgba(190,190,190,0.2)]" />
          <Skeleton className="mt-3 h-10 w-20 rounded-sm bg-[rgba(190,190,190,0.2)]" />
        </CardRow>
      </CardBody>
    </PaddedCard>
  );
}
