import Link from "next/link";
import { ReactElement, useEffect, useState } from "react";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

export default function WelcomeStudents(): ReactElement {
  const [firstTime, setFirstTime] = useLocalStorage("firstTime", true);
  // localStorage only exists in the browser, so render nothing on the server
  // and show the modal after the page has loaded.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) {
    return null;
  }

  return (
    // Was an antd Modal, 625px wide; closing it (X, Esc, outside) marks it seen
    <Dialog
      open={firstTime}
      onOpenChange={(open) => !open && setFirstTime(false)}
    >
      <DialogContent className="max-w-[625px]" aria-describedby={undefined}>
        <div>
          {/* Same size as the antd h1 it was. The classes go on DialogTitle,
              so they replace its defaults instead of adding to them */}
          <DialogTitle
            asChild
            className="mb-[0.5em] mt-0 text-[28px] font-medium leading-[1.5715] tracking-normal"
          >
            <h1>Welcome to the Khoury Office Hours app! 🎉</h1>
          </DialogTitle>
          If you run into any issues while using the app, the help guide can be
          found in the menu by clicking on the circular profile in the nav bar.
          <br />
          <br />
          Take a look at our <Link href={"/about"}>About Page</Link> to learn
          more about the team behind the app.
        </div>
      </DialogContent>
    </Dialog>
  );
}
