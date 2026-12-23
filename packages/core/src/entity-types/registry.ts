import automotiveDealerGroupV1 from "../../entity-types/automotive.dealer_group@1.json" with { type: "json" };
import automotiveFranchisedDealerV1 from "../../entity-types/automotive.franchised_dealer@1.json" with { type: "json" };
import automotiveIndependentDealerV1 from "../../entity-types/automotive.independent_dealer@1.json" with { type: "json" };
import automotiveRetailerV1 from "../../entity-types/automotive.retailer@1.json" with { type: "json" };
import businessServicesCompanyV1 from "../../entity-types/business_services.company@1.json" with { type: "json" };
import weddingsBusinessV1 from "../../entity-types/weddings.business@1.json" with { type: "json" };
import weddingsPhotographerV1 from "../../entity-types/weddings.photographer@1.json" with { type: "json" };
import weddingsPlannerV1 from "../../entity-types/weddings.planner@1.json" with { type: "json" };
import weddingsVenueV1 from "../../entity-types/weddings.venue@1.json" with { type: "json" };
import { EntityTypeRegistry } from "./resolve";

/**
 * Every published industry layer. To add or change one, add a file for a new version under
 * `packages/core/entity-types/` and list it here; a published version is never edited or removed,
 * because tenants and child layers pin it. A test checks that every file is listed.
 */
export const industryLayers = [
  automotiveDealerGroupV1,
  automotiveFranchisedDealerV1,
  automotiveIndependentDealerV1,
  automotiveRetailerV1,
  businessServicesCompanyV1,
  weddingsBusinessV1,
  weddingsPhotographerV1,
  weddingsPlannerV1,
  weddingsVenueV1,
] as const;

export const entityTypeRegistry = new EntityTypeRegistry(industryLayers);
