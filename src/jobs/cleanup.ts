// TODO!: Build out this job so that it will periodically remove past events from the database.
// it will remove events for a specific location, including all associated data
// such as artist events
// mappings. It should maintain the database to be clear and only future events are stored.

import supabase from "../services/supabaseClient";
import logger from "../services/logger";

export const execute = async (): Promise<void> => {
  logger.info("Starting cleanup job - removing past events");

  try {
    const now = new Date().toISOString();

    // Delete events that have already occurred
    const { data: deletedEvents, error } = await supabase
      .from("prtnr_events")
      .delete()
      .lt("date", now)
      .select("id");

    if (error) {
      logger.error({ err: error }, "Failed to delete past events:");
      throw error;
    }

    if (deletedEvents && deletedEvents.length > 0) {
      logger.info(`Deleted ${deletedEvents.length} past events`);
    } else {
      logger.info("No past events found to delete");
    }
  } catch (error) {
    logger.error({ err: error }, "Cleanup job failed:");
    throw error;
  }
};
