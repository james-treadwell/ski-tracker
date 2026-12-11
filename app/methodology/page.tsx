import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { OpenMeteoAttribution, OpenSkiMapAttribution } from "@/components/attribution";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export const metadata: Metadata = {
  title: "How the forecast works",
  description:
    "Where Snowcast's data comes from, how the models are blended into one snow forecast, and when it updates.",
};

const link = "underline underline-offset-4 hover:text-foreground";

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h2 id={id} className="font-heading text-xl font-semibold tracking-tight">
        {title}
      </h2>
      {children}
    </section>
  );
}

export default function MethodologyPage() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-10 px-4 py-10 leading-relaxed sm:px-6">
      <header className="flex flex-col gap-2">
        <Link href="/" className="flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" aria-hidden />
          All resorts
        </Link>
        <h1 className="font-heading text-3xl font-semibold tracking-tight">How the forecast works</h1>
        <p className="text-muted-foreground">
          Snowcast gives each Colorado resort a snow forecast at three elevations (base, mid-mountain and summit). It
          combines several weather models into one number, then shows a range for how much more or less could fall.
          Numbers show in inches and °F by default; switch to centimetres and °C at the top of any page.
        </p>
      </header>

      <Section id="sources" title="Where the data comes from">
        <ul className="flex list-disc flex-col gap-2 pl-5">
          <li>
            <strong>Weather models, through Open-Meteo.</strong> Six forecast models: the high-resolution HRRR and
            the National Blend of Models (NBM) from NOAA, the American GFS, the European ECMWF, the German ICON and the
            Canadian GEM. We ask for each resort&apos;s exact base, mid and summit elevations, so temperatures are
            adjusted for height.
          </li>
          <li>
            <strong>Ensembles, through Open-Meteo.</strong> The European, American and Canadian ensembles each run
            their model 21 to 51 times with slightly different starting conditions. How much those runs disagree is
            what sets the forecast range.
          </li>
          <li>
            <strong>National Weather Service.</strong> The latest forecast discussion from the local NWS office:
            forecasters&apos; own notes on what they expect and why. We show it next to the numbers.
          </li>
          <li>
            <strong>SNOTEL.</strong> Automated snow stations run by the USDA Natural Resources Conservation Service.
            We link each resort to up to three nearby stations and show what they measured: snow depth, water content,
            precipitation and temperature.
          </li>
          <li>
            <strong>Avalanche danger.</strong> The Colorado Avalanche Information Center&apos;s daily rating for the
            backcountry around each resort, from 1 (Low) to 5 (Extreme), via avalanche.org. It describes terrain
            outside the ski area&apos;s boundaries, not the groomed runs. Read the full CAIC forecast before
            heading out.
          </li>
          <li>
            <strong>Ski areas, through OpenSkiMap.</strong> The location and base and summit elevations of US downhill
            ski areas, as mapped by OpenStreetMap contributors.
          </li>
        </ul>
      </Section>

      <Section id="blend" title="How the blend works">
        <p>For each elevation and each hour of the next 10 days:</p>
        <ol className="flex list-decimal flex-col gap-3 pl-5">
          <li>
            <strong>Rain or snow.</strong> We estimate the snow level, the elevation below which precipitation falls as
            rain. It sits about 1,000 ft (300 m) below the freezing level. For models that don&apos;t report a freezing level,
            we estimate it from the temperature at that spot. Precipitation counts fully as snow 500 ft (150 m) or
            more above the snow level and fully as rain 500 ft or more below it, with a mix in between. This is why base and
            summit can get very different totals from the same storm.
          </li>
          <li>
            <strong>Weighted average.</strong> We average the models&apos; snow-water amounts, giving more weight to the
            models that do better at that range. The high-resolution HRRR counts most in the first day and drops out
            after two, when its forecast ends. The global models carry the later days. Every day we check each model&apos;s
            recent forecasts against SNOTEL measurements at each resort (on days cold enough that precipitation fell
            as snow), and shift weight toward the ones that have been closer. With little history the shift is
            small: after 15 scored days a model has moved halfway from its starting weight, and further as days
            add up.
          </li>
          <li>
            <strong>Water into snow.</strong> Colder snow is fluffier, so the same water makes more snow. We use the
            warmest temperature the snow falls through on its way down. Snow is about 8 times as deep as its water
            near freezing (32 °F, 0 °C), 12 times at 28 °F (−2 °C), 20 times at 14 °F (−10 °C) and 25 times at
            5 °F (−15 °C).
          </li>
          <li>
            <strong>Range.</strong> The headline number is the most likely amount (the median). The range runs from
            the 10th to the 90th percentile: roughly a 1-in-10 chance of less than the low end and a 1-in-10 chance of
            more than the high end. We take how wide the ensembles&apos; spread is compared with their median and
            apply that to our blended amount. The confidence badge combines how wide that range is with how much the
            models disagree with each other: high when both are tight, low when either is wide.
          </li>
          <li>
            <strong>Totals.</strong> Hourly amounts add up to totals for the next 24 hours, 48 hours, 72 hours, 5 days
            and 10 days, all starting from the current hour. If the models don&apos;t cover a whole period, we leave
            that total out instead of showing a number that&apos;s too low.
          </li>
        </ol>
      </Section>

      <Section id="updates" title="When the data updates">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>What</TableHead>
              <TableHead>How often</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow>
              <TableCell>HRRR and NBM, then the blend</TableCell>
              <TableCell>Every hour, around 20 to 35 minutes past</TableCell>
            </TableRow>
            <TableRow>
              <TableCell>GFS, ECMWF, ICON, GEM and the 11-day NBM</TableCell>
              <TableCell>Every 6 hours</TableCell>
            </TableRow>
            <TableRow>
              <TableCell>Ensembles</TableCell>
              <TableCell>Every 6 hours</TableCell>
            </TableRow>
            <TableRow>
              <TableCell>NWS forecast discussions</TableCell>
              <TableCell>Every 3 hours</TableCell>
            </TableRow>
            <TableRow>
              <TableCell>SNOTEL observations and avalanche danger</TableCell>
              <TableCell>Once a day, around 9 AM Mountain time</TableCell>
            </TableRow>
          </TableBody>
        </Table>
        <p>
          The blend runs every hour with the newest run of each model, so the forecasts from slower models reach the
          site within an hour of arriving. Each page shows when its numbers were last updated.
        </p>
      </Section>

      <Section id="limits" title="Limitations">
        <ul className="flex list-disc flex-col gap-2 pl-5">
          <li>
            Ranges over several days are currently wider than they should be. The ensembles are stored as 6-hour
            amounts, and adding those up overstates the spread over longer periods. A fix is planned.
          </li>
          <li>
            The model weights are starting values, not yet tuned to how each model has done in Colorado.
          </li>
          <li>
            In very cold air the snow level can show far below the resort. That simply means snow at every elevation.
          </li>
          <li>
            SNOTEL stations sit near, not on, the slopes, and depth can drop from day to day as snow settles.
          </li>
        </ul>
      </Section>

      <Section id="credits" title="Credits">
        <ul className="flex list-disc flex-col gap-2 pl-5">
          <li>
            <OpenMeteoAttribution />. Snowcast changes the data: it combines the models, converts rain and snow, and
            adds up totals as described above. Open-Meteo draws on open data from national weather services including
            NOAA, ECMWF, DWD and Environment and Climate Change Canada.
          </li>
          <li>
            Forecast discussions from the{" "}
            <a href="https://www.weather.gov/" className={link}>
              National Weather Service
            </a>
            .
          </li>
          <li>
            Snow observations from{" "}
            <a href="https://nwcc-apps.sc.egov.usda.gov/imap/" className={link}>
              USDA NRCS SNOTEL
            </a>
            .
          </li>
          <li>
            Avalanche danger from the{" "}
            <a href="https://avalanche.state.co.us/" className={link}>
              Colorado Avalanche Information Center
            </a>
            , via{" "}
            <a href="https://avalanche.org/" className={link}>
              avalanche.org
            </a>
            .
          </li>
          <li>
            <OpenSkiMapAttribution />.
          </li>
        </ul>
      </Section>
    </main>
  );
}
