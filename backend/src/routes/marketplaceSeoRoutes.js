import { Router } from "express";
import { publicCatalogPage, sitemapIndex, sitemapPart } from "../controllers/marketplaceSeoController.js";

const router = Router();
router.get("/sitemap.xml", sitemapIndex);
router.get("/sitemaps/:name", sitemapPart);
router.get("/models/:slug", publicCatalogPage("models"));
router.get("/scenes/:slug", publicCatalogPage("scenes"));
export default router;
