// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { slowQuerySchedulerTrigger } from "forge-sql-orm";
import { FORGE_SQL_ORM } from "../../database/DbUtils";
import { exceptionHandlerTrigger, trigger } from "../../core/decorators";

/** Slow queries of the last day, printed to the logs (forge-sql-orm reads them from TiDB). */
@trigger
class SlowQueryTrigger {
  @exceptionHandlerTrigger("The slow query report failed")
  async handler() {
    return slowQuerySchedulerTrigger(FORGE_SQL_ORM, { hours: 24, timeout: 3000 });
  }
}

export default new SlowQueryTrigger();
