import { Monitor, Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import React, { ReactElement, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

// The nav bar's theme button: Light, Dark, or System (follows the computer).
// next-themes remembers the choice and sets the "dark" class on <html>.
export default function ThemeToggle({
  className,
}: {
  className?: string;
}): ReactElement {
  const { theme, resolvedTheme, setTheme } = useTheme();
  // The theme is only known in the browser; show the sun until then so the
  // server and first client render match
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const isDark = mounted && resolvedTheme === "dark";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="icon"
          aria-label="Change theme"
          data-cy="theme-toggle"
          className={
            "size-8 bg-oh-surface text-oh-text-secondary hover:bg-oh-surface-hover hover:text-oh-text " +
            (className ?? "")
          }
        >
          {isDark ? (
            <Moon className="size-4" aria-hidden />
          ) : (
            <Sun className="size-4" aria-hidden />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-36">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          Theme
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          value={mounted ? theme : undefined}
          onValueChange={setTheme}
        >
          <DropdownMenuRadioItem value="light" data-cy="theme-light">
            <Sun className="mr-2 size-4" aria-hidden />
            Light
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark" data-cy="theme-dark">
            <Moon className="mr-2 size-4" aria-hidden />
            Dark
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="system" data-cy="theme-system">
            <Monitor className="mr-2 size-4" aria-hidden />
            System
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
