import { app } from "./server.ts";
app().listen(Number(process.env.PORT ?? 4300), process.env.HOST ?? "127.0.0.1");
