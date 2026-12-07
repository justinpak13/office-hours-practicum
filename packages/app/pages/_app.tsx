import { AppProps } from "next/app";
import { ThemeProvider } from "next-themes";
import "react-big-calendar/lib/css/react-big-calendar.css";
import "../styles/global.css";
import "../styles/tailwind.css";
import "../components/Schedule/fullcalendar.css";
import { Footer } from "../components/common/Footer";
import styled from "styled-components";
import { ReactElement, useEffect } from "react";
import { ErrorBoundary } from "../components/common/ErrorBoundary";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";

// Commenting out Sentry for now
// import * as Sentry from "@sentry/node";

// if (process.env.NODE_ENV === "production" && typeof window !== "undefined") {
//   Sentry.init({
//     enabled: process.env.NODE_ENV === "production",
//     dsn: "https://9cfb47804c93495ba3a66a9d79cec084@o440615.ingest.sentry.io/5557379",
//     tracesSampleRate: 0.2,
//   });
// }

const Layout = styled.div`
  min-height: 100vh;
  display: flex;
  flex-direction: column;
`;

const Content = styled.div`
  flex: 1 0 auto;
  display: flex;
  flex-direction: column;
`;

function MyApp({ Component, pageProps }: AppProps): ReactElement {
  useEffect(() => {
    const registerServiceWorker = async () => {
      if ("serviceWorker" in navigator) {
        try {
          const registration = await navigator.serviceWorker.register(
            "/service-worker.js"
          );
          console.log(
            "Service Worker registered with scope:",
            registration.scope
          );
        } catch (error) {
          console.error("Service Worker registration failed:", error);
        }
      }
    };

    registerServiceWorker();
  }, []);

  return (
    // ThemeProvider (next-themes): Light, Dark or System, remembered per
    // browser. It puts the "dark" class on <html> before the page shows, so
    // there's no flash of the wrong theme.
    <ThemeProvider
      attribute="class"
      defaultTheme="light"
      enableSystem
      disableTransitionOnChange
    >
      {/* TooltipProvider: every shadcn Tooltip needs one above it */}
      <TooltipProvider delayDuration={200}>
        <Layout>
          <Content>
            <ErrorBoundary>
              <Component {...pageProps} />
            </ErrorBoundary>
          </Content>
          <Footer />
          {/* shadcn toasts (Sonner) */}
          <Toaster />
        </Layout>
      </TooltipProvider>
    </ThemeProvider>
  );
}

export default MyApp;
