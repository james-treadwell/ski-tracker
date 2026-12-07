/** The Open-Meteo credit required by CC BY 4.0, shared by the footer and the methodology page. */
export function OpenMeteoAttribution() {
  return (
    <>
      <a href="https://open-meteo.com/" className="underline underline-offset-4 hover:text-foreground">
        Weather data by Open-Meteo.com
      </a>{" "}
      (
      <a
        href="https://creativecommons.org/licenses/by/4.0/"
        className="underline underline-offset-4 hover:text-foreground"
      >
        CC BY 4.0
      </a>
      )
    </>
  );
}
