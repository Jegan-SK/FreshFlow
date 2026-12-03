# FreshFlow — Antigravity project context

## Read this first

This folder contains the project requirements converted from Word to Markdown. Use `00_REVIEW1_AGENT_BRIEF.md` as the compact working brief. Consult the full source documents when a detail is unclear; do not load or reproduce every document into the working context unless needed.

## Document order and authority

1. **`00_REVIEW1_AGENT_BRIEF.md`** — concise current working brief, known local implementation state and Review 1 acceptance workflow.
2. **`01_Implementation_Plan.md`** — overall PERN architecture, product workflow, milestones, API/front-end plan and definition of done. Its Sections 6–8 contain an older 13-table schema; those sections are superseded for database structure.
3. **`02_Functional_Design_Draft_0.3.md`** — functional requirements and business workflows from Part A of the original review pack. The original Part B (Database Design Draft 1.0) was intentionally omitted because it is obsolete.
4. **`03_Database_Design_Draft_1.1.md`** — logical relational schema and database rules before the live PostgreSQL implementation was inspected.
5. **`04_Database_Design_Amendment_Draft_1.2.md`** — comparison of Draft 1.1 with the actual PostgreSQL metadata and functions/views pasted from pgAdmin, plus post-draft changes.

## Conflict-resolution rules

- For the **business workflow**, use Functional Design Draft 0.3 and the Implementation Plan. If they differ on build order, prioritize the Review 1 milestone scope in the Implementation Plan.
- For the **database**, inspect the live `freshflow_db` database and use Draft 1.1 plus Amendment 1.2. Do not assume the earlier 13-table ERD in the Implementation Plan or 13-table Database Draft 1.0 is current.
- The actual database schema takes precedence over guessed column names. For example, the live `stock_movements` quantity column is `base_quantity`; do not assume the Draft 1.1 name `requested_base_quantity` exists.
- Do not silently change database constraints, triggers, indexes or table structures. Any additional migration must be separate, explained and approved before execution.
- Distinguish **implemented**, **verified**, **proposed** and **not yet tested**. Do not claim a workflow works merely because a route or SQL function exists.

## Markdown assets

The `assets/` subfolders contain diagrams extracted from the source DOCX files. The 13-table ERD in the old Implementation Plan is historical only. The ERD in Database Draft 1.1 is the relevant logical-design image, amended by the 16th table `goods_receipt_items` described in Amendment 1.2.
