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

/** The OpenStreetMap credit required by the ODbL for the ski area catalog, shared by the footer and the methodology page. */
export function OpenSkiMapAttribution() {
  return (
    <>
      Ski area data ©{" "}
      <a href="https://www.openstreetmap.org/copyright" className="underline underline-offset-4 hover:text-foreground">
        OpenStreetMap contributors
      </a>{" "}
      (ODbL), via{" "}
      <a href="https://openskimap.org" className="underline underline-offset-4 hover:text-foreground">
        OpenSkiMap
      </a>
    </>
  );
}
