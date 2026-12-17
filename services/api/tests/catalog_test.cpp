#include "modules/catalog/Catalog.hpp"
#include "platform/Json.hpp"
#include "platform/Errors.hpp"
#include <iostream>

int main() {
    const auto draft=bee::decode(R"JSON({"slug":"test-hive","status":"active","brandId":null,"categoryIds":["11111111-1111-4111-8111-111111111111"],"mediaIds":[],"translations":{"ru":{"name":"Улей","description":"","seoTitle":"","seoDescription":""},"ro":{"name":"Stup","description":"","seoTitle":"","seoDescription":""}},"variants":[{"sku":"T-1","name":"Standard","priceMinor":10050,"active":true,"attributes":{}}]})JSON");
    auto reject=[](const Json::Value& value) {
        try { bee::catalog::validateDraft(value); } catch(const bee::Error& error) { if(error.status==422)return; }
        throw std::runtime_error("Invalid draft accepted");
    };
    try {
        bee::catalog::validateDraft(draft);
        auto invalid=draft; invalid["variants"][0]["priceMinor"]=-1; reject(invalid);
        invalid=draft; invalid["variants"][0]["priceMinor"]=10.1; reject(invalid);
        invalid=draft; invalid["variants"][0]["active"]=false; reject(invalid);
        invalid=draft; invalid["variants"].append(invalid["variants"][0]); reject(invalid);
        invalid=draft; invalid["categoryIds"].append(invalid["categoryIds"][0]); reject(invalid);
        invalid=draft; invalid["translations"].removeMember("ro"); reject(invalid);
        invalid=draft; invalid["slug"]="../unsafe"; reject(invalid);
        invalid=draft; invalid["translations"]["ru"]["name"]="   "; reject(invalid);
        auto fitted=draft; fitted["variants"][0]["hiveSystems"].append("dadant"); fitted["variants"][0]["hiveSystems"].append("horizontal");
        bee::catalog::validateDraft(fitted);
        invalid=fitted; invalid["variants"][0]["hiveSystems"].append("dadant"); reject(invalid);
        invalid=draft; invalid["variants"][0]["hiveSystems"]="dadant"; reject(invalid);
        invalid=draft; invalid["variants"][0]["hiveSystems"].append("Dadant 435"); reject(invalid);
        auto placed=draft; placed["apiarySlot"]="hive"; placed["variants"][0]["packSize"]=10;
        bee::catalog::validateDraft(placed);
        placed["apiarySlot"]=Json::Value(); bee::catalog::validateDraft(placed);
        invalid=draft; invalid["apiarySlot"]="Улей"; reject(invalid);
        invalid=draft; invalid["variants"][0]["packSize"]=0; reject(invalid);
        invalid=draft; invalid["variants"][0]["packSize"]=1001; reject(invalid);
        invalid=draft; invalid["variants"][0]["packSize"]="10"; reject(invalid);
        const auto kit=bee::catalog::parseKit("1000000","dadant","3","smoker,gloves","ro");
        if(kit.budget!=1000000 || kit.colonies!=3 || kit.owned!="smoker,gloves" || kit.locale!="ro") throw std::runtime_error("Kit request misread");
        if(bee::catalog::parseKit("500","horizontal","","","").colonies!=1) throw std::runtime_error("Kit colonies default");
        auto refuse=[](const char* budget,const char* hive,const char* colonies,const char* owned) {
            try { bee::catalog::parseKit(budget,hive,colonies,owned,""); } catch(const bee::Error& error) { if(error.status==400)return; }
            throw std::runtime_error("Invalid kit request accepted");
        };
        refuse("","dadant","1",""); refuse("0","dadant","1",""); refuse("-5","dadant","1",""); refuse("100000001","dadant","1","");
        refuse("1000","","1",""); refuse("1000","Dadant 435","1",""); refuse("1000","dadant","0",""); refuse("1000","dadant","51","");
        refuse("1000","dadant","1","smoker,smoker"); refuse("1000","dadant","1","smoker,"); refuse("1000","dadant","1",",smoker");
        std::cout << "Catalog validation boundary checks passed\n";
    } catch(const std::exception& error) {std::cerr << error.what() << '\n';return 1;}
}
