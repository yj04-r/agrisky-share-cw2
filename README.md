# AgriSky Share — front-end

COM682 Cloud Native Development · Coursework 2 · Jihaoyu Yang · B01089318

Static front end for AgriSky Share, a drone-imagery sharing platform.
It is served from the `$web` container of an Azure Storage account and talks to
five Azure Logic Apps that implement the REST API over Cosmos DB and Blob Storage.

## Structure

| Path | Purpose |
| --- | --- |
| `index.html` | gallery, upload dialog, edit dialog, API panel |
| `css/styles.css` | all styling, no framework |
| `js/app.js` | config block, REST calls, upload queue, filters |
| `azure-pipelines.yml` | Azure DevOps build: assemble + verify + publish artifact |

## REST API

| Code | Operation | Method + path |
| --- | --- | --- |
| IUPS | insert / upload | `POST images` (multipart) |
| RAI | retrieve all | `GET images?farmId={pk}&top=100&offset=0` |
| RIPS | retrieve individual | `GET images/{farmId}/{id}` |
| UIPS | update | `PUT images/{farmId}/{id}` |
| DIPS | delete | `DELETE images/{farmId}/{id}` |

Each call is a Logic App HTTP trigger with a SAS signature; the URLs live in the
`CONFIG` block of `js/app.js`.
