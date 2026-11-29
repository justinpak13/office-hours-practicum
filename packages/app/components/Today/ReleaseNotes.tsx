import { API } from "@koh/api-client";
import { ReactElement, useEffect, useState } from "react";
import { BlockMapType, NotionRenderer } from "react-notion";
import { toast } from "sonner";
import useSWR from "swr";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export default function ReleaseNotes(): ReactElement {
  const [releaseNotesLastSeen, setReleaseNotesLastSeen] = useLocalStorage(
    "releaseNotesLastSeen",
    null
  );
  const [showReleaseNotes, setShowReleaseNotes] = useState(false);
  const { data } = useSWR(`api/v1/release_notes`, async () =>
    API.releaseNotes.get()
  );

  const hasNewNotes =
    (!releaseNotesLastSeen && data?.lastUpdatedUnixTime) ||
    new Date(releaseNotesLastSeen) < new Date(data?.lastUpdatedUnixTime);

  // Was antd notification.open (it stayed until clicked). A toast that stays
  // until dismissed, with a button for the notes. In an effect, not during
  // render, so it isn't shown more than once.
  useEffect(() => {
    if (!hasNewNotes) return;
    toast("We've got new features/bug fixes", {
      description: "Click to see what's new!",
      duration: Infinity,
      className: "hide-in-percy",
      action: {
        label: "See what's new",
        onClick: () => setShowReleaseNotes(true),
      },
    });
    setReleaseNotesLastSeen(new Date());
  }, [hasNewNotes, setReleaseNotesLastSeen]);

  const openLinksInNewTab = (e) => {
    if (e.target.className === "notion-link") {
      e.preventDefault();
      window.open(e.target.href);
    }
  };

  return (
    <div onClick={openLinksInNewTab}>
      {data?.releaseNotes ? (
        // Was an antd Modal, 625px wide, with no footer
        <Dialog open={showReleaseNotes} onOpenChange={setShowReleaseNotes}>
          <DialogContent
            className="max-h-[85vh] max-w-[625px] overflow-y-auto"
            aria-describedby={undefined}
          >
            <DialogHeader>
              <DialogTitle>Release Notes</DialogTitle>
            </DialogHeader>
            <NotionRenderer blockMap={data.releaseNotes as BlockMapType} />
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
