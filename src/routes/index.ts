import { Hono } from "hono";
import type { AppEnv } from "../env";
import { admin } from "./admin";
import { auth } from "./auth";
import { cart } from "./cart";
import { catalog } from "./catalog";
import { config } from "./config";
import { designs } from "./designs";
import { delivery } from "./delivery";
import { health } from "./health";
import { orders } from "./orders";
import { uploads } from "./uploads";
import { users } from "./users";
import { payments } from "./payments";

export const routes = new Hono<AppEnv>();

routes.route("/", health);
routes.route("/", config);
routes.route("/", auth);
routes.route("/", catalog);
routes.route("/", cart);
routes.route("/", orders);
routes.route("/", payments);
routes.route("/", delivery);
routes.route("/", admin);
routes.route("/", users);
routes.route("/", designs);
routes.route("/", uploads);
