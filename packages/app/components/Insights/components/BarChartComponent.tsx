import dynamic from "next/dynamic";

import { BarChartOutputType } from "@koh/common";
import { useTheme } from "next-themes";
import React, { ReactElement } from "react";

const Bar = dynamic(
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore
  () =>
    import("@ant-design/charts").then((charts) => {
      // The charts' dark theme, but see-through so the card's colour shows
      charts.G2.registerTheme("oh-dark", {
        ...charts.G2.getTheme("dark"),
        background: "transparent",
      });
      return charts.Bar;
    }),
  {
    ssr: false,
  }
);

interface BarChartTypes {
  output: BarChartOutputType;
}

function BarChartComponent({ output }: BarChartTypes): ReactElement {
  const { resolvedTheme } = useTheme();
  const config = {
    // Dark mode: the charts' dark theme (registered above)
    ...(resolvedTheme === "dark" && { theme: "oh-dark" }),
    data: output.data,
    xField: output.xField,
    yField: output.yField,
    seriesField: output.seriesField,
    legend: { position: "top-left" },
    xAxisName: output.xAxisName,
    yAxisName: output.yAxisName,
  };

  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore
  return <Bar {...config} />;
}

export default BarChartComponent;
