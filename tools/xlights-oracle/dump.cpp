// Loads an xlights_rgbeffects.xml with xLights' own ModelManager and prints,
// as JSON on stdout, where the house preview draws every light.
//
//   xlights_oracle_dump <xlights_rgbeffects.xml> <xLights commit> <layout sha256>
//                       [<networks sha256> <show folder>]
//   xlights_oracle_dump --caps <xLights commit>
//
// --caps prints the controller capabilities ReworkStartChannel reads, for
// every variant in resources/controllers (see DumpCaps).
//
// The commit and the sha256 of the layout (and of the networks file) are
// copied into the JSON, so the test can tell a stale dump from a mismatch. So
// is the environment variable XLWV_DUMP_SOURCES, the hash of the oracle's own
// sources that run.sh computes, written as "dumpSources".
// With a show folder, its xlights_networks.xml is loaded first, as xLights
// loads a show (OutputManager::Load), so controller-relative start channels
// resolve.
//
// Per model (sorted by name, as ModelManager keeps them): name, DisplayAs as
// written in the file, the type xLights resolved it to, the 0-based start
// channel, its centre (GetHcenterPos, GetVcenterPos, GetDcenterPos after
// PrepareToDraw, never flattened: what ModelPreview::Render sorts the models
// on every frame) and, per node in node order, the node's 0-based start channel and
// each coord as [x, y, z] (a coord's bufX and bufY are not dumped: past the
// first coord they are uninitialised memory for nodes a model's own code never
// reaches, so they would change from run to run). x, y, z are world positions as
// Model::DisplayModelOnWindow draws them (Model.cpp:3459): the node's
// screenX/Y/Z through the model's screen-location matrix after
// PrepareToDraw(is_3d, false), flattened to z = 0 in 2D. Boxed models draw
// with BoxedScreenLocation::ApplyModelViewMatrices, whose matrix is
// GetModelViewMatrix(is_3d); the other locations draw with the matrix their
// TranslatePoint applies. is_3d is the layout's LayoutMode3D setting
// (TabSequence.cpp:682).
//
// Each model is also drawn once through Model::DisplayModelOnWindow into
// xLights' own recording graphics context (tests/unit/core/
// test_modelcore_fakegfx.h), with no colour override, as the house preview
// draws it. Per model: "centre", its GetHcenterPos/GetVcenterPos/
// GetDcenterPos (ModelPreview sorts models by it); "program", which of the
// preview's two programs drew its lights ("solid", "transparent", or "none"
// for an inactive model); and for the solid and blended circle styles
// (Antialias 2 and 3), "circles": per node in node order, every vertex of
// its triangles as x, y, z through the same matrix as the coords, three per
// triangle (two rim vertices, then the centre), and "rimColour", the colour
// index of a rim vertex less the centre's (0 solid, the node count blended).
// A Custom model whose background image loads adds "background": the six
// vertices of its textured quad as x, y, z, u, v through the same matrix,
// the brightness and alpha it is drawn with, the program that drew it, and
// whether any of the model's lights were drawn before it.
//
// Draw calls are recorded through one graphics context (RecordingContext),
// built on xLights' own test double (tests/unit/core/test_modelcore_fakegfx.h)
// with xlMetalGraphicsContext's matrix stack: each vertex's x, y, z go
// through the matrices the call was made under, as xlMetalGraphicsContext
// applies them (rotations by angle * 3.14159 / 180), with no camera, so
// world positions.
//
// An Image or Label model also gets "draws": what its DisplayModelOnWindow
// draws in the house preview (no colour, allowSelected false). Per draw call,
// in the order the preview runs them: the program it went into ("solid" or
// "transparent"), the call ("texture" with the colour it passed, or "lines"),
// and each vertex as [x, y, z, u, v], u and v as given. An Image whose
// picture is in the container (an absolute path under /layouts, the
// mounted fixture folder) draws it; any other draws its red box and cross.
//
// Then the view objects (sorted by name, as ViewObjectManager keeps them and
// ModelPreview::Render draws them): name, DisplayAs as written, whether
// xLights draws it in this layout (ModelPreview::ShouldDrawViewObject: 3D-only
// objects only in 3D; a controller object, in either, when the house
// preview's ControllerObjectContext::None shows its Visibility, which is
// Always only, and the networks file holds its controller), and every
// draw call its Draw queues. Calls are listed per program ("solid" then
// "transparent", the solidViewObjectProgram and transparentViewObjectProgram
// ModelPreview::EndDrawing runs), in the order they run: lines and
// triangles as [x, y, z, r, g, b, a] per vertex, textures as [x, y, z, u, v]
// per vertex with the brightness and alpha passed to drawTexture and the
// size of the image the texture holds, and a tinted texture (a controller's
// label: drawTexture with a colour, kind "colorTexture") as [x, y, z, u, v]
// per vertex with that colour. A mesh call ("meshSolids") has no vertices:
// it gives the file, the brightness, the matrix, the vertex count and the
// bounds, as a DMX model's mesh calls below do. The view objects draw
// through a context that hands out real meshes, so a controller object
// loads xLights' own resources/meshobjects/controller/controller.obj.
//
// DMX models draw shapes in place of their nodes. When the layout's root has
// an <oracleFrames> element (one <frame> per frame, each with
// <set ch="<1-based channel>" values="v,v,..."/> children; every other channel
// is 0), each DMX model also gets "draws": per frame, what the house preview
// draws for it (ModelPreview::Render with frame data: SetNodeChannelValues on
// every node, then DisplayModelOnWindow(preview, ctx, solid, transparent,
// is_3d)), recorded by a graphics context built on xLights' own GPU-free one
// (tests/unit/core/test_modelcore_fakegfx.h) that keeps the matrix stack: per
// program, solid then transparent, the draw calls in order, each with its
// vertices in world space as [x, y, z, r, g, b, a] (lines and triangles) or
// [x, y, z, u, v] with the texture's file, brightness and alpha (textures),
// as the model's own matrices leave it: a DMX model's z is not flattened in 2D
// (most park their shapes on the 0.5 plane scaled by 0.001, in front of the
// z = 0 lights under the preview's depth test). Each model is drawn once with every channel 0 before the
// frames, so images are loaded as they are on every draw after xLights'
// first, and the frames are then drawn in order on the same model, as
// playback does (a servo at 0 holds the frame before). A <frame ms="..."> is
// drawn at that frame time (ModelPreview::Render's frameTime, 0 when absent,
// and 0 for the draw before the frames), which a moving head's pan and tilt
// follow: DmxMovingHead::DrawModel limits their slew by the time since the
// draw before and holds them on a draw at the same time. These "draws" are a
// list of frames, each {"solid": [...], "transparent": [...]}; an Image's or
// Label's are a list of calls.
//
// Only the house preview's models are listed, drawn and given frames: those
// whose LayoutGroup is "Default" or "All Previews" (a group's members are
// not added here, as TabSequence.cpp:1888 adds them). Any other model is
// loaded but never drawn and never has a channel set, as the house preview
// leaves it; its name goes in "outsidePreview", a key written only when
// there is one. A model of the preview can still follow it (MotionParent),
// as xLights finds every model through ModelManager::GetModel.
//
// The frames are drawn as the house preview draws one (ModelPreview::Render):
// every model's nodes are set from the frame, then each model draws, in
// name order. A model with a MotionParent then also gets, per frame:
// "motion", its preview motion (Model::GetMotionTransform) as 16 floats
// column by column, or null when it does not move; for a model drawn as
// lights, "moved", every light of every node in node order as [x, y, z]
// through the matrix its draw step applies (the location's
// ApplyModelViewMatrices with that motion set, z = 0 in 2D); for a Custom
// model with a background, "movedBackground", the quad's six vertices as
// x, y, z through the same matrix; and for an Image or Label,
// "frameDraws", its draws on that frame as "draws" lists them. Its own
// "draws" and "coords" above are drawn before any frame (every channel 0).
//
// A DMX model that draws meshes (the Moving Head Adv's Mesh::Draw) loads them
// through the context it draws with, as xLights does (Mesh::loadObject), so
// every context here hands out real xlMesh objects read from the file. Its
// mesh calls ("meshSolids", "meshWireframe" in the solid program,
// "meshTransparents" in the transparent one) have no vertices of their own:
// each gives the file the mesh was loaded from ("image"), the brightness
// passed ("bright"), the matrix in force as 16 floats column by column, as
// the vertices' matrix is, z not flattened ("matrix"), the vertex count of
// the file's triangles ("corners") and xlMesh's bounds of its v records as
// min x, y, z then max x, y, z ("bounds"). A mesh with a material whose
// colour the model forces (xlMesh::SetMaterialColor: the Skull's eye colour)
// also gives each such material as [name, r, g, b, a] ("forced"); a call
// with none has no "forced".

#include <algorithm>
#include <array>
#include <filesystem>
#include <cstdio>
#include <cstdlib>
#include <map>
#include <set>
#include <string>
#include <vector>

#include <pugixml.hpp>
#include <spdlog/sinks/stdout_sinks.h>
#include <spdlog/spdlog.h>

#include <memory>
#include <vector>

#include "models/BoxedScreenLocation.h"
#include "models/ControllerObject.h"
#include "models/ViewObject.h"
#include "models/ViewObjectManager.h"
#include "models/Model.h"
#include "models/ModelManager.h"
#include "models/Node.h"
#include "controllers/ControllerCaps.h"
#include "outputs/OutputManager.h"
#include "utils/FileUtils.h"

#include <glm/gtc/matrix_transform.hpp>

// The unpacked xLights tree in the container (the Dockerfile); its tests are
// not on the include path.
#include "/xlights/tests/unit/core/test_modelcore_fakegfx.h"

namespace {

// A texture accumulator that keeps its vertices.
struct KeptTVA : xlVertexTextureAccumulator {
    std::vector<float> v;
    void AddVertex(float x, float y, float z, float tx, float ty) override { v.insert(v.end(), { x, y, z, tx, ty }); }
    uint32_t getCount() override { return (uint32_t)(v.size() / 5); }
};

// An xlMesh as xLights loads it, which also tells the file it was read from
// and how many vertices its triangles have (tinyobj triangulates the faces).
struct CountedMesh : xlMesh {
    CountedMesh(xlGraphicsContext* ctx, const std::string& file) : xlMesh(ctx, file) {}
    const std::string& File() const { return filename; }
    size_t Corners() const {
        size_t n = 0;
        if (objectsLoaded) {
            for (const auto& s : objects.GetShapes()) n += s.mesh.indices.size();
        }
        return n;
    }
    // The materials whose colour SetMaterialColor forced, in file order.
    std::vector<std::pair<std::string, xlColor>> Forced() const {
        std::vector<std::pair<std::string, xlColor>> out;
        for (const auto& m : materials) {
            if (m.forceColor) out.emplace_back(m.name, m.color);
        }
        return out;
    }
};

// The recording context, also keeping the last textured quad drawn, with its
// brightness and alpha and how many light draws came before it.
struct BkgContext : fakegfx::FakeContext {
    std::vector<float> quad;
    int brightness = -1, alpha = -1, drawsBefore = -1;
    // A model's meshes load on its first draw, which is this context's: the
    // Mesh keeps the xlMesh for every draw after.
    std::unique_ptr<xlMesh> loadMeshFromObjFile(const std::string& file) override { return std::make_unique<CountedMesh>(this, file); }
    xlVertexTextureAccumulator* createVertexTextureAccumulator() override { return new KeptTVA(); }
    // Named, as MatrixContext names them: DmxImage keeps the texture its
    // first draw made, keyed by preview name (the same for every
    // FakePreview), and the DMX draws report each texture's file.
    xlTexture* createTexture(const xlImage&, const std::string& name, bool) override {
        auto* t = new fakegfx::FakeTexture();
        t->SetName(name);
        return t;
    }
    xlGraphicsContext* drawTexture(xlVertexTextureAccumulator* va, xlTexture*, int b, uint8_t a, int, int) override {
        ++textures;
        quad = static_cast<KeptTVA*>(va)->v;
        brightness = b;
        alpha = a;
        drawsBefore = points + triangles;
        return this;
    }
};

// fakegfx::FakePreview whose graphics context, the one models load their
// images through, is the recording context.
struct BkgPreview : fakegfx::FakePreview {
    BkgContext bctx;
    explicit BkgPreview(bool is3d) : fakegfx::FakePreview(1000, 1000, is3d) {}
    xlGraphicsContext* getCurrentGraphicsContext() override { return &bctx; }
};

// Where the Dockerfile unpacks the xLights commit; its resources/ holds the
// controller definitions (resources/controllers) a networks file refers to.
constexpr const char* XLIGHTS_RESOURCES = "/xlights/resources";

std::string Json(const std::string& s) {
    std::string out = "\"";
    for (unsigned char c : s) {
        if (c == '"' || c == '\\') {
            out += '\\';
            out += (char)c;
        } else if (c < 0x20) {
            char buf[8];
            snprintf(buf, sizeof(buf), "\\u%04x", c);
            out += buf;
        } else {
            out += (char)c;
        }
    }
    return out + "\"";
}

std::string Num(float v) {
    if (v == 0.0f) v = 0.0f; // no "-0"
    char buf[32];
    snprintf(buf, sizeof(buf), "%.9g", (double)v);
    return buf;
}

// One draw call, as the recording context saw it run.
struct Draw {
    std::string program; // "solid" or "transparent"
    std::string kind;    // "lines", "texture", "colorTexture", or the other primitive's name
    // World x, y, z, then u, v (textures) or r, g, b, a (lines) per vertex.
    std::vector<std::vector<float>> verts;
    int brightness = 0;
    int alpha = 0;
    xlColor colour; // colorTexture's
    int imageWidth = 0;
    int imageHeight = 0;
    // A mesh call's: the file, the matrix (16 floats, column by column), the
    // vertex count of its triangles and its bounds (min x, y, z, max x, y, z).
    std::string file;
    std::vector<float> matrix;
    size_t corners = 0;
    std::array<float, 6> bounds{};
};

// Texture vertices, kept.
struct RecTexVA : xlVertexTextureAccumulator {
    std::vector<std::array<float, 5>> v;
    void AddVertex(float x, float y, float z, float tx, float ty) override { v.push_back({ x, y, z, tx, ty }); }
    uint32_t getCount() override { return (uint32_t)v.size(); }
};

struct SizedTexture : fakegfx::FakeTexture {
    int w = 0, h = 0;
};

// The fake context with xlMetalGraphicsContext's matrix stack
// (xlMetalGraphicsContext.mm:1820-1913), recording what each draw call draws
// into draws, tagged with program.
struct RecordingContext : fakegfx::FakeContext {
    glm::mat4 view{ 1.0f };
    glm::mat4 model{ 1.0f };
    std::vector<glm::mat4> stack;
    std::string program;
    std::vector<Draw> draws;

    xlVertexTextureAccumulator* createVertexTextureAccumulator() override { return new RecTexVA(); }
    xlTexture* createTexture(const xlImage& image, const std::string&, bool) override {
        auto* t = new SizedTexture();
        t->w = image.GetWidth();
        t->h = image.GetHeight();
        return t;
    }
    xlGraphicsContext* PushMatrix() override {
        stack.push_back(view);
        stack.push_back(model);
        return this;
    }
    xlGraphicsContext* PopMatrix() override {
        if (stack.size() >= 2) {
            model = stack.back();
            stack.pop_back();
            view = stack.back();
            stack.pop_back();
        }
        return this;
    }
    xlGraphicsContext* Translate(float x, float y, float z) override {
        model = glm::translate(model, glm::vec3(x, y, z));
        return this;
    }
    xlGraphicsContext* Rotate(float angle, float x, float y, float z) override {
        model = glm::rotate(model, angle * 3.14159f / 180.0f, glm::vec3(x, y, z));
        return this;
    }
    xlGraphicsContext* Scale(float x, float y, float z) override {
        model = glm::scale(model, glm::vec3(x, y, z));
        return this;
    }
    xlGraphicsContext* ApplyMatrix(const glm::mat4& m) override {
        model = model * m;
        return this;
    }
    xlGraphicsContext* ScaleViewMatrix(float x, float y, float z) override {
        view = glm::scale(view, glm::vec3(x, y, z));
        return this;
    }
    xlGraphicsContext* TranslateViewMatrix(float x, float y, float z) override {
        view = glm::translate(view, glm::vec3(x, y, z));
        return this;
    }

    // A vertex through the current matrices, then its other values.
    std::vector<float> Vertex(float x, float y, float z, std::initializer_list<float> rest) const {
        const glm::vec4 p = view * model * glm::vec4(x, y, z, 1.0f);
        std::vector<float> out{ p.x, p.y, p.z };
        out.insert(out.end(), rest);
        return out;
    }
    Draw& Add(const std::string& kind) {
        draws.push_back(Draw{ program, kind });
        return draws.back();
    }
    static int Count(uint32_t avail, int s, int c) { return c < 0 ? (int)avail - s : c; }
    // Metal's drawTexture draws the whole accumulator whatever start and count
    // say (xlMetalGraphicsContext.mm:1726, :1759).
    void Textured(Draw& d, xlVertexTextureAccumulator* va) const {
        for (const auto& e : static_cast<RecTexVA*>(va)->v) d.verts.push_back(Vertex(e[0], e[1], e[2], { e[3], e[4] }));
    }

    xlGraphicsContext* drawTexture(xlVertexTextureAccumulator* va, xlTexture*, const xlColor& c, int, int) override {
        Draw& d = Add("colorTexture");
        d.colour = c;
        Textured(d, va);
        return this;
    }
    xlGraphicsContext* drawTexture(xlVertexTextureAccumulator* va, xlTexture* t, int brightness, uint8_t alpha, int, int) override {
        Draw& d = Add("texture");
        d.brightness = brightness;
        d.alpha = alpha;
        if (auto* st = dynamic_cast<SizedTexture*>(t)) {
            d.imageWidth = st->w;
            d.imageHeight = st->h;
        }
        Textured(d, va);
        return this;
    }
    xlGraphicsContext* drawLines(xlVertexAccumulator* v, const xlColor& col, int s, int c) override {
        auto* r = static_cast<fakegfx::RecVA*>(v);
        Draw& d = Add("lines");
        for (int i = s; i < s + Count(v->getCount(), s, c); ++i) {
            d.verts.push_back(Vertex(r->v[i].x, r->v[i].y, r->v[i].z, { (float)col.red, (float)col.green, (float)col.blue, (float)col.alpha }));
        }
        return this;
    }
    xlGraphicsContext* drawLines(xlVertexColorAccumulator* v, int s, int c) override {
        auto* r = static_cast<fakegfx::RecCVA*>(v);
        Draw& d = Add("lines");
        for (int i = s; i < s + Count(v->getCount(), s, c); ++i) {
            const auto& e = r->v[i];
            d.verts.push_back(Vertex(e.x, e.y, e.z, { (float)e.c.red, (float)e.c.green, (float)e.c.blue, (float)e.c.alpha }));
        }
        return this;
    }
    xlGraphicsContext* drawLineStrip(xlVertexColorAccumulator*, int, int) override { Add("lineStrip"); return this; }
    xlGraphicsContext* drawTriangles(xlVertexColorAccumulator* v, int s, int c) override {
        auto* r = static_cast<fakegfx::RecCVA*>(v);
        Draw& d = Add("triangles");
        for (int i = s; i < s + Count(v->getCount(), s, c); ++i) {
            const auto& e = r->v[i];
            d.verts.push_back(Vertex(e.x, e.y, e.z, { (float)e.c.red, (float)e.c.green, (float)e.c.blue, (float)e.c.alpha }));
        }
        return this;
    }
    xlGraphicsContext* drawTriangles(xlVertexAccumulator*, const xlColor&, int, int) override { Add("triangles"); return this; }
    // Real meshes, read from the file, so a view object that loads one
    // (ControllerObject::Draw) draws it rather than its fallback.
    std::unique_ptr<xlMesh> loadMeshFromObjFile(const std::string& file) override { return std::make_unique<CountedMesh>(this, file); }
    void Meshed(const char* kind, xlMesh* mesh, int brightness) {
        Draw& d = Add(kind);
        d.brightness = brightness;
        if (auto* cm = dynamic_cast<CountedMesh*>(mesh)) {
            d.file = cm->File();
            d.corners = cm->Corners();
            d.bounds = { cm->GetXMin(), cm->GetYMin(), cm->GetZMin(), cm->GetXMax(), cm->GetYMax(), cm->GetZMax() };
        }
        const glm::mat4 m = view * model;
        for (int c = 0; c < 4; ++c) {
            for (int r = 0; r < 4; ++r) d.matrix.push_back(m[c][r]);
        }
    }
    xlGraphicsContext* drawMeshSolids(xlMesh* mesh, int brightness, bool) override { Meshed("meshSolids", mesh, brightness); return this; }
    xlGraphicsContext* drawMeshTransparents(xlMesh* mesh, int brightness) override { Meshed("meshTransparents", mesh, brightness); return this; }
    xlGraphicsContext* drawMeshWireframe(xlMesh* mesh, int brightness) override { Meshed("meshWireframe", mesh, brightness); return this; }
};

std::string ColourJson(int r, int g, int b, int a) {
    return "[" + std::to_string(r) + ", " + std::to_string(g) + ", " + std::to_string(b) + ", " + std::to_string(a) + "]";
}

// What the house preview draws for m (ModelPreview::Render: no colour,
// allowSelected false), as "draws" JSON: each call with its program, a
// texture's colour or brightness and alpha, the first vertex's colour for
// lines, and each vertex as [x, y, z, u, v] (u, v 0 for lines).
std::string Draws(Model* m, bool is3d) {
    fakegfx::FakePreview preview(1000, 1000, is3d);
    RecordingContext rec;
    m->DisplayModelOnWindow(&preview, &rec, preview.solid.get(), preview.transparent.get(), is3d, nullptr, false);
    rec.program = "solid";
    preview.solid->runSteps(&rec);
    rec.program = "transparent";
    preview.transparent->runSteps(&rec);
    std::string out = "[";
    for (size_t i = 0; i < rec.draws.size(); ++i) {
        const Draw& d = rec.draws[i];
        const bool lines = d.kind == "lines";
        std::string extra;
        if (d.kind == "colorTexture") {
            extra = ", \"colour\": " + ColourJson(d.colour.red, d.colour.green, d.colour.blue, d.colour.alpha);
        } else if (d.kind == "texture") {
            extra = ", \"brightness\": " + std::to_string(d.brightness) + ", \"alpha\": " + std::to_string(d.alpha);
        } else if (lines) {
            const auto& v = d.verts;
            extra = ", \"colour\": " + (v.empty() ? ColourJson(0, 0, 0, 255) : ColourJson((int)v[0][3], (int)v[0][4], (int)v[0][5], (int)v[0][6]));
        }
        const std::string call = d.kind == "colorTexture" ? "texture" : d.kind;
        out += (i == 0 ? "\n        " : ",\n        ");
        out += "{\"program\": " + Json(d.program) + ", \"call\": " + Json(call) + extra + ", \"verts\": [";
        // Only a texture's vertices carry u and v.
        const bool uv = d.kind == "texture" || d.kind == "colorTexture";
        for (size_t k = 0; k < d.verts.size(); ++k) {
            const auto& v = d.verts[k];
            const float u = !uv || v.size() < 5 ? 0.0f : v[3];
            const float w = !uv || v.size() < 5 ? 0.0f : v[4];
            out += (k == 0 ? "[" : ", [") + Num(v[0]) + ", " + Num(v[1]) + ", " + Num(v[2]) + ", " + Num(u) + ", " + Num(w) + "]";
        }
        out += "]}";
    }
    return out + (rec.draws.empty() ? "]" : "\n      ]");
}

// A view object's draws in one program, as "solid" or "transparent" JSON.
std::string DrawsJson(const std::vector<Draw>& all, const std::string& program) {
    std::vector<const Draw*> draws;
    for (const Draw& d : all) {
        if (d.program == program) draws.push_back(&d);
    }
    std::string out = "[";
    for (size_t i = 0; i < draws.size(); ++i) {
        const Draw& d = *draws[i];
        out += (i == 0 ? "\n" : ",\n");
        out += "        {\"kind\": " + Json(d.kind);
        if (d.kind == "texture") {
            out += ", \"brightness\": " + std::to_string(d.brightness) + ", \"alpha\": " + std::to_string(d.alpha) +
                   ", \"imageWidth\": " + std::to_string(d.imageWidth) + ", \"imageHeight\": " + std::to_string(d.imageHeight);
        } else if (d.kind == "colorTexture") {
            out += ", \"colour\": " + ColourJson(d.colour.red, d.colour.green, d.colour.blue, d.colour.alpha);
        } else if (d.kind.rfind("mesh", 0) == 0) {
            out += ", \"file\": " + Json(d.file) + ", \"brightness\": " + std::to_string(d.brightness) +
                   ", \"corners\": " + std::to_string(d.corners) + ", \"matrix\": [";
            for (size_t j = 0; j < d.matrix.size(); ++j) out += (j == 0 ? "" : ", ") + Num(d.matrix[j]);
            out += "], \"bounds\": [";
            for (size_t j = 0; j < d.bounds.size(); ++j) out += (j == 0 ? "" : ", ") + Num(d.bounds[j]);
            out += "]";
        }
        out += ", \"verts\": [";
        for (size_t k = 0; k < d.verts.size(); ++k) {
            out += k == 0 ? "[" : ", [";
            for (size_t c = 0; c < d.verts[k].size(); ++c) {
                out += (c == 0 ? "" : ", ") + Num(d.verts[k][c]);
            }
            out += "]";
        }
        out += "]}";
    }
    return out + (draws.empty() ? "]" : "\n      ]");
}

// One recorded draw call of a DMX model.
struct Call {
    const char* kind; // "lines", "triangles", "texture", "meshSolids", "meshWireframe" or "meshTransparents"
    std::vector<std::vector<float>> v;
    std::string image; // a texture's name; a mesh's file
    int bright = 0, alpha = 0;
    bool mesh = false;
    std::vector<float> matrix; // a mesh's: 16, column by column
    size_t corners = 0;        // a mesh's
    std::array<float, 6> bounds{}; // a mesh's: min x, y, z, max x, y, z
    std::vector<std::pair<std::string, xlColor>> forced; // a mesh's forced material colours
};

// fakegfx::FakeContext with the matrix stack kept: every matrix operation
// multiplies the current matrix on the right, as xlMetalGraphicsContext does
// for the model and view matrices (ScaleViewMatrix included: it lands between
// the transforms before it and those after it), and each draw records its
// vertices through it.
struct MatrixContext : fakegfx::FakeContext {
    glm::mat4 m{ 1.0f };
    std::vector<glm::mat4> stack;
    std::vector<Call>* out = nullptr;
    bool flat = false;

    xlGraphicsContext* PushMatrix() override { stack.push_back(m); return this; }
    xlGraphicsContext* PopMatrix() override {
        if (!stack.empty()) {
            m = stack.back();
            stack.pop_back();
        }
        return this;
    }
    xlGraphicsContext* Translate(float x, float y, float z) override { m = glm::translate(m, glm::vec3(x, y, z)); return this; }
    // xlMetalGraphicsContext::Rotate: degrees, turned with 3.14159f
    xlGraphicsContext* Rotate(float a, float x, float y, float z) override { m = glm::rotate(m, a * 3.14159f / 180.0f, glm::vec3(x, y, z)); return this; }
    xlGraphicsContext* Scale(float x, float y, float z) override { m = glm::scale(m, glm::vec3(x, y, z)); return this; }
    xlGraphicsContext* ApplyMatrix(const glm::mat4& a) override { m = m * a; return this; }
    xlGraphicsContext* SetModelMatrix(const glm::mat4& a) override { m = m * a; return this; }
    xlGraphicsContext* SetCamera(const glm::mat4& a) override { m = m * a; return this; }
    xlGraphicsContext* ScaleViewMatrix(float x, float y, float z) override { m = glm::scale(m, glm::vec3(x, y, z)); return this; }
    xlGraphicsContext* TranslateViewMatrix(float x, float y, float z) override { m = glm::translate(m, glm::vec3(x, y, z)); return this; }

    glm::vec3 World(float x, float y, float z) const {
        glm::vec4 w = m * glm::vec4(x, y, z, 1.0f);
        return glm::vec3(w.x, w.y, flat ? 0.0f : w.z);
    }
    void Colored(const char* kind, xlVertexColorAccumulator* va, int s, int c) {
        auto* rec = static_cast<fakegfx::RecCVA*>(va);
        int end = c < 0 ? (int)rec->v.size() : s + c;
        Call call{ kind };
        for (int i = s; i < end && i < (int)rec->v.size(); ++i) {
            const auto& p = rec->v[i];
            glm::vec3 w = World(p.x, p.y, p.z);
            call.v.push_back({ w.x, w.y, w.z, (float)p.c.red, (float)p.c.green, (float)p.c.blue, (float)p.c.alpha });
        }
        if (out != nullptr && !call.v.empty()) out->push_back(call);
    }
    xlGraphicsContext* drawLines(xlVertexColorAccumulator* v, int s, int c) override { Colored("lines", v, s, c); return this; }
    xlGraphicsContext* drawTriangles(xlVertexColorAccumulator* v, int s, int c) override { Colored("triangles", v, s, c); return this; }
    // xlMetalGraphicsContext::drawTexture: two triangles, in its vertex order.
    xlGraphicsContext* drawTexture(xlTexture* t, float x, float y, float x2, float y2, float tx, float ty, float tx2, float ty2,
                                   bool, int brightness, int alpha) override {
        Call call{ "texture" };
        const float q[6][4] = { { x, y, tx, ty }, { x2, y, tx2, ty }, { x2, y2, tx2, ty2 }, { x, y, tx, ty }, { x, y2, tx, ty2 }, { x2, y2, tx2, ty2 } };
        for (const auto& c : q) {
            glm::vec3 w = World(c[0], c[1], 0.0f);
            call.v.push_back({ w.x, w.y, w.z, c[2], c[3] });
        }
        call.image = t != nullptr ? t->GetName() : "";
        call.bright = brightness;
        call.alpha = alpha;
        if (out != nullptr) out->push_back(call);
        return this;
    }
    xlTexture* createTexture(const xlImage&, const std::string& name, bool) override {
        auto* t = new fakegfx::FakeTexture();
        t->SetName(name);
        return t;
    }
    std::unique_ptr<xlMesh> loadMeshFromObjFile(const std::string& file) override { return std::make_unique<CountedMesh>(this, file); }
    void Meshed(const char* kind, xlMesh* mesh, int brightness) {
        Call call{ kind };
        call.mesh = true;
        call.bright = brightness;
        if (auto* cm = dynamic_cast<CountedMesh*>(mesh)) {
            call.image = cm->File();
            call.corners = cm->Corners();
            call.bounds = { cm->GetXMin(), cm->GetYMin(), cm->GetZMin(), cm->GetXMax(), cm->GetYMax(), cm->GetZMax() };
            call.forced = cm->Forced();
        }
        for (int c = 0; c < 4; ++c) {
            for (int r = 0; r < 4; ++r) call.matrix.push_back(m[c][r]);
        }
        if (out != nullptr) out->push_back(call);
    }
    xlGraphicsContext* drawMeshSolids(xlMesh* mesh, int brightness, bool) override { Meshed("meshSolids", mesh, brightness); return this; }
    xlGraphicsContext* drawMeshTransparents(xlMesh* mesh, int brightness) override { Meshed("meshTransparents", mesh, brightness); return this; }
    xlGraphicsContext* drawMeshWireframe(xlMesh* mesh, int brightness) override { Meshed("meshWireframe", mesh, brightness); return this; }
};

// fakegfx::FakePreview drawing through a MatrixContext at a frame time.
struct MatrixPreview : fakegfx::FakePreview {
    MatrixContext mctx;
    uint32_t frameTime;
    MatrixPreview(bool is3d, uint32_t ms) : fakegfx::FakePreview(1000, 1000, is3d), frameTime(ms) { mctx.flat = !is3d; }
    xlGraphicsContext* getCurrentGraphicsContext() override { return &mctx; }
    uint32_t getCurrentFrameTime() const override { return frameTime; }
};

std::string CallsJson(const std::vector<Call>& calls) {
    std::string out = "[";
    for (size_t i = 0; i < calls.size(); ++i) {
        const Call& c = calls[i];
        out += std::string(i == 0 ? "" : ", ") + "{\"kind\": \"" + c.kind + "\"";
        if (std::string(c.kind) == "texture") {
            out += ", \"image\": " + Json(c.image) + ", \"bright\": " + std::to_string(c.bright) + ", \"alpha\": " + std::to_string(c.alpha);
        }
        if (c.mesh) {
            out += ", \"image\": " + Json(c.image) + ", \"bright\": " + std::to_string(c.bright) + ", \"corners\": " + std::to_string(c.corners) + ", \"matrix\": [";
            for (size_t j = 0; j < c.matrix.size(); ++j) out += (j == 0 ? "" : ", ") + Num(c.matrix[j]);
            out += "], \"bounds\": [";
            for (size_t j = 0; j < c.bounds.size(); ++j) out += (j == 0 ? "" : ", ") + Num(c.bounds[j]);
            out += "]";
            if (!c.forced.empty()) {
                out += ", \"forced\": [";
                for (size_t j = 0; j < c.forced.size(); ++j) {
                    const xlColor& fc = c.forced[j].second;
                    out += std::string(j == 0 ? "[" : ", [") + Json(c.forced[j].first) + ", " + std::to_string(fc.red) + ", " +
                           std::to_string(fc.green) + ", " + std::to_string(fc.blue) + ", " + std::to_string(fc.alpha) + "]";
                }
                out += "]";
            }
        }
        out += ", \"v\": [";
        for (size_t k = 0; k < c.v.size(); ++k) {
            out += k == 0 ? "[" : ", [";
            for (size_t j = 0; j < c.v[k].size(); ++j) out += (j == 0 ? "" : ", ") + Num(c.v[k][j]);
            out += "]";
        }
        out += "]}";
    }
    return out + "]";
}

// What the house preview draws for model m with the channels in data, at frame time ms.
std::string DrawJson(Model* m, const std::vector<unsigned char>& data, bool is3d, uint32_t ms) {
    for (uint32_t n = 0; n < m->GetNodeCount(); ++n) {
        int32_t start = m->NodeStartChannel(n);
        unsigned char zero[4] = { 0, 0, 0, 0 };
        m->SetNodeChannelValues(n, start >= 0 && (size_t)start < data.size() ? &data[start] : zero);
    }
    std::vector<Call> solid, transparent;
    MatrixPreview preview(is3d, ms);
    // A DMX model's z is what its own code and the 2D projection leave it:
    // the 0.5 plane scaled by 0.001 (DmxMovingHead.cpp:189), which the 2D
    // preview's depth test then draws in front of z = 0 lights. Only an Image
    // or Label asks the context to flatten (ScaleViewMatrix(1, 1, 0),
    // ImageModel.cpp:347, LabelModel.cpp:166), which this context does by
    // dropping z.
    preview.mctx.flat = !is3d && !m->IsDMXModel();
    m->DisplayModelOnWindow(&preview, &preview.mctx, preview.solid.get(), preview.transparent.get(), is3d);
    preview.mctx.out = &solid;
    preview.solid->runSteps(&preview.mctx);
    preview.mctx.out = &transparent;
    preview.transparent->runSteps(&preview.mctx);
    return "{\"solid\": " + CallsJson(solid) + ", \"transparent\": " + CallsJson(transparent) + "}";
}

// --caps: what ModelManager::ReworkStartChannel reads of a controller's
// capabilities (ControllerCaps), for every vendor / model / variant in
// resources/controllers, as xLights' own ControllerCaps::GetControllerConfig
// resolves each. The names are read off the .xcontroller files (sorted by file
// name; the order of the variants inside a model is the file's), the values
// are asked of xLights. src/core/controller-caps.ts is checked against it.
int DumpCaps(const std::string& commit) {
    namespace fs = std::filesystem;
    std::vector<fs::path> files;
    for (const auto& entry : fs::directory_iterator(std::string(XLIGHTS_RESOURCES) + "/controllers")) {
        if (entry.is_regular_file() && entry.path().extension() == ".xcontroller") files.push_back(entry.path());
    }
    std::sort(files.begin(), files.end());
    std::vector<std::unique_ptr<pugi::xml_document>> docs;
    const char* dumpSources = std::getenv("XLWV_DUMP_SOURCES");
    std::string out = "{\n  \"dumpSources\": " + Json(dumpSources == nullptr ? "" : dumpSources) + ",\n  \"xlightsCommit\": " + Json(commit) +
                      ",\n  \"variants\": [";
    bool first = true;
    for (const auto& file : files) {
        docs.push_back(std::make_unique<pugi::xml_document>());
        if (!docs.back()->load_file(file.string().c_str())) {
            fprintf(stderr, "cannot read %s\n", file.string().c_str());
            return 1;
        }
        for (pugi::xml_node v : docs.back()->children("Vendor")) {
            const std::string vendor = v.attribute("Name").as_string("");
            for (pugi::xml_node c : v.children("Controller")) {
                const std::string model = c.attribute("Name").as_string("");
                for (pugi::xml_node var : c.children("Variant")) {
                    const std::string variant = var.attribute("Name").as_string("");
                    ControllerCaps* caps = ControllerCaps::GetControllerConfig(vendor, model, variant);
                    out += first ? "\n    " : ",\n    ";
                    first = false;
                    if (caps == nullptr) {
                        out += "{\"vendor\": " + Json(vendor) + ", \"model\": " + Json(model) + ", \"variant\": " + Json(variant) + ", \"caps\": null}";
                        continue;
                    }
                    std::string alt;
                    for (const auto& a : caps->GetAlternativeVariantNames()) alt += (alt.empty() ? "" : ", ") + Json(a);
                    out += "{\"vendor\": " + Json(vendor) + ", \"model\": " + Json(model) + ", \"variant\": " + Json(variant) +
                           ", \"altVariants\": [" + alt + "]" +
                           ", \"dmxAfterPixels\": " + (caps->DMXAfterPixels() ? "true" : "false") +
                           ", \"needsFullUniverseForDMX\": " + (caps->NeedsFullUniverseForDMX() ? "true" : "false") +
                           ", \"supportsUniversePerString\": " + (caps->SupportsUniversePerString() ? "true" : "false") +
                           ", \"maxPixelPort\": " + std::to_string(caps->GetMaxPixelPort()) +
                           ", \"maxSerialPort\": " + std::to_string(caps->GetMaxSerialPort()) +
                           ", \"maxLEDPanelMatrixPort\": " + std::to_string(caps->GetMaxLEDPanelMatrixPort()) +
                           ", \"maxVirtualMatrixPort\": " + std::to_string(caps->GetMaxVirtualMatrixPort()) + "}";
                }
            }
        }
    }
    out += "\n  ]\n}\n";
    fputs(out.c_str(), stdout);
    return 0;
}

} // namespace

int main(int argc, char** argv) {
    if (argc == 3 && std::string(argv[1]) == "--caps") {
        spdlog::set_default_logger(spdlog::stderr_logger_mt("oracle"));
        FileUtils::SetResourcesDir(XLIGHTS_RESOURCES);
        return DumpCaps(argv[2]);
    }
    if (argc != 4 && argc != 6) {
        fprintf(stderr,
                "usage: %s <xlights_rgbeffects.xml> <xLights commit> <layout sha256> "
                "[<networks sha256> <show folder>]\n",
                argv[0]);
        return 2;
    }
    const std::string networksSha = argc == 6 ? argv[4] : "";
    const char* dumpSources = std::getenv("XLWV_DUMP_SOURCES");
    if (dumpSources == nullptr || *dumpSources == '\0') {
        fprintf(stderr, "XLWV_DUMP_SOURCES is not set; run through tools/xlights-oracle/run.sh\n");
        return 2;
    }
    // xLights logs through spdlog's default logger, which writes to stdout
    // (stdout is the JSON), and through named loggers it expects the app to
    // register: loading an Ethernet controller pings it on a thread that logs
    // to "curl", and a missing logger is a null pointer there. All go to stderr.
    spdlog::set_default_logger(spdlog::stderr_logger_mt("oracle"));
    for (const char* name : { "curl", "job", "opengl", "render", "work" }) {
        spdlog::stderr_logger_mt(name);
    }
    FileUtils::SetResourcesDir(XLIGHTS_RESOURCES);
    pugi::xml_document doc;
    if (!doc.load_file(argv[1])) {
        fprintf(stderr, "cannot read %s\n", argv[1]);
        return 1;
    }
    pugi::xml_node root = doc.child("xrgb");
    const bool is3d = std::string(root.child("settings").child("LayoutMode3D").attribute("value").as_string("0")) == "1";

    std::map<std::string, std::string> displayAs;
    for (pugi::xml_node e : root.child("models").children("model")) {
        displayAs[e.attribute("name").as_string()] = e.attribute("DisplayAs").as_string();
    }

    OutputManager om;
    if (argc == 6 && !om.Load(argv[5])) {
        fprintf(stderr, "cannot load the xlights_networks.xml in %s\n", argv[5]);
        return 1;
    }
    ModelManager mm(&om);
    mm.LoadModels(root.child("models"), 1000, 1000);
    // Opening a show folder recalculates the start channels twice more after
    // LoadModels' own pass, each pass starting from the nodes the last one
    // left: the immediate WORK_CALCULATE_START_CHANNELS (TabSetup.cpp:702,
    // run by xLightsFrame::RecalcModels at xLightsMain.cpp:3085), then
    // TabSetup.cpp:727. A start channel chained to a submodel whose parent
    // comes later in a pass only settles there. Between them, TabSetup.cpp:722
    // runs ReworkStartChannel, which rewrites the start channels of the models
    // on a controller's ports and of the models on "No Controller".
    mm.RecalcStartChannels();
    mm.ReworkStartChannel();
    om.SomethingChanged(); // TabSetup.cpp:726
    mm.RecalcStartChannels();

    // <oracleFrames>: the channel data of each frame drawn for the DMX models.
    std::vector<std::vector<unsigned char>> frames;
    std::vector<uint32_t> frameTimes;
    for (pugi::xml_node f : root.child("oracleFrames").children("frame")) {
        frameTimes.push_back(f.attribute("ms").as_uint(0));
        std::vector<unsigned char> data(1 << 16, 0);
        for (pugi::xml_node set : f.children("set")) {
            size_t ch = (size_t)set.attribute("ch").as_int(1) - 1;
            std::string values = set.attribute("values").as_string();
            size_t pos = 0;
            while (pos <= values.size() && ch < data.size()) {
                size_t comma = values.find(',', pos);
                std::string v = values.substr(pos, comma == std::string::npos ? std::string::npos : comma - pos);
                data[ch++] = (unsigned char)std::stoi(v);
                if (comma == std::string::npos) break;
                pos = comma + 1;
            }
        }
        frames.push_back(std::move(data));
    }

    std::set<std::string> loaded;
    std::string out = "{\n  \"dumpSources\": " + Json(dumpSources) + ",\n  \"xlightsCommit\": " + Json(argv[2]) +
                      ",\n  \"layoutSha256\": " + Json(argv[3]) +
                      ",\n  \"networksSha256\": " + Json(networksSha) + ",\n  \"is3d\": " + (is3d ? "true" : "false") +
                      ",\n  \"models\": [";
    bool firstModel = true;
    // Each model's entry is written in two goes: what it draws on its own
    // first (out, up to its tail), then what the frames draw, once every
    // model has its own.
    const size_t head = out.size();
    std::vector<Model*> listed;
    std::vector<size_t> tails;
    std::map<Model*, std::vector<float>> bkgQuads; // a Custom model's background quad, model-local
    std::vector<std::string> outsidePreview;
    for (const auto& [name, m] : mm) {
        if (m == nullptr || m->GetDisplayAs() == DisplayAsType::ModelGroup) continue;
        loaded.insert(name);
        if (m->GetLayoutGroup() != "Default" && m->GetLayoutGroup() != "All Previews") {
            outsidePreview.push_back(name);
            continue;
        }
        ModelScreenLocation& loc = m->GetModelScreenLocation();
        loc.PrepareToDraw(is3d, false);
        const auto* boxed = dynamic_cast<const BoxedScreenLocation*>(&loc);
        const glm::mat4 mv = boxed != nullptr ? boxed->GetModelViewMatrix(is3d) : glm::mat4(1.0f);

        // Model-local to world, as the coords below and the circles go.
        auto toWorld = [&](float& x, float& y, float& z) {
            if (boxed != nullptr) {
                const glm::vec4 v = mv * glm::vec4(x, y, z, 1.0f);
                x = v.x;
                y = v.y;
                z = v.z;
            } else {
                loc.TranslatePoint(x, y, z);
            }
            if (!is3d) z = 0.0f;
        };

        // One draw into the recording context; an inactive model is drawn
        // as the house preview draws it (IsNoCurrentModel): none of its
        // lights, but a Custom model's background image, and an Image or
        // Label in full (their DisplayModelOnWindow never asks IsActive).
        BkgPreview fp(is3d);
        fp.noCurrentModel = true;
        BkgContext& ctx = fp.bctx;
        ctx.setContextualValue("modelPreview", static_cast<IModelPreview*>(&fp));
        const size_t ivasBefore = ctx.ivas.size();
        m->DisplayModelOnWindow(&fp, &ctx, fp.solid.get(), fp.transparent.get(), is3d, nullptr, false, false, false, 0, nullptr);
        fakegfx::RecIVA* iva = ctx.ivas.size() > ivasBefore ? ctx.ivas.back() : nullptr;
        auto drawn = [&]() { return ctx.points + ctx.triangles; };
        const int drawsBefore = drawn();
        fp.solid->runSteps(&ctx);
        const bool solid = drawn() > drawsBefore;
        const int texturesAfterSolid = ctx.textures;
        fp.transparent->runSteps(&ctx);
        const bool transparent = !solid && drawn() > drawsBefore;
        const char* program = solid ? "solid" : transparent ? "transparent" : "none";

        out += firstModel ? "\n" : ",\n";
        firstModel = false;
        out += "    {\"name\": " + Json(name) + ", \"displayAs\": " + Json(displayAs[name]) +
               ", \"type\": " + Json(m->GetDisplayAsString()) +
               ", \"active\": " + (m->IsActive() ? "true" : "false") +
               ", \"startChannel\": " + std::to_string(m->GetFirstChannel()) +
               ", \"centre\": [" + Num(m->GetHcenterPos()) + ", " + Num(m->GetVcenterPos()) + ", " + Num(m->GetDcenterPos()) + "]" +
               ", \"program\": " + Json(program) + ", \"nodes\": [";
        for (uint32_t n = 0; n < m->GetNodeCount(); ++n) {
            const auto* node = m->GetNode(n);
            out += n == 0 ? "\n" : ",\n";
            out += "      {\"ch\": " + std::to_string(m->NodeStartChannel(n)) + ", \"coords\": [";
            for (size_t c = 0; c < node->Coords.size(); ++c) {
                const auto& co = node->Coords[c];
                float x = co.screenX, y = co.screenY, z = co.screenZ;
                toWorld(x, y, z);
                out += (c == 0 ? "[" : ", [") + Num(x) + ", " + Num(y) + ", " + Num(z) + "]";
            }
            out += "]}";
        }
        out += m->GetNodeCount() == 0 ? "]" : "\n    ]";

        const int style = (int)m->GetPixelStyle();
        if ((style == 2 || style == 3) && iva != nullptr && m->IsActive()) {
            // Triangles come in the preview's depth-sorted node order; the
            // centre vertex carries the node's own colour index.
            std::vector<std::vector<float>> perNode(m->GetNodeCount());
            long rim = 0;
            for (size_t t = 0; t + 2 < iva->v.size(); t += 3) {
                const uint32_t n = iva->v[t + 2].idx;
                if (t == 0) rim = (long)iva->v[t].idx - (long)n;
                if (n >= perNode.size()) continue;
                for (size_t k = 0; k < 3; ++k) {
                    float x = iva->v[t + k].x, y = iva->v[t + k].y, z = iva->v[t + k].z;
                    toWorld(x, y, z);
                    perNode[n].push_back(x);
                    perNode[n].push_back(y);
                    perNode[n].push_back(z);
                }
            }
            out += ",\n    \"rimColour\": " + std::to_string(rim) + ", \"circles\": [";
            for (size_t n = 0; n < perNode.size(); ++n) {
                out += n == 0 ? "\n      [" : ",\n      [";
                for (size_t k = 0; k < perNode[n].size(); ++k) out += (k == 0 ? "" : ", ") + Num(perNode[n][k]);
                out += "]";
            }
            out += perNode.empty() ? "]" : "\n    ]";
        }
        // Only a Custom model's quad is its background: an Image's picture is
        // a textured quad too, and goes in its "draws".
        if (!ctx.quad.empty() && m->GetDisplayAs() == DisplayAsType::Custom) {
            out += ",\n    \"background\": {\"brightness\": " + std::to_string(ctx.brightness) +
                   ", \"alpha\": " + std::to_string(ctx.alpha) +
                   ", \"program\": " + Json(texturesAfterSolid > 0 ? "solid" : "transparent") +
                   ", \"afterLights\": " + (ctx.drawsBefore > drawsBefore ? "true" : "false") + ", \"vertices\": [";
            for (size_t k = 0; k + 4 < ctx.quad.size(); k += 5) {
                float x = ctx.quad[k], y = ctx.quad[k + 1], z = ctx.quad[k + 2];
                toWorld(x, y, z);
                out += (k == 0 ? "" : ", ") + Num(x) + ", " + Num(y) + ", " + Num(z) + ", " + Num(ctx.quad[k + 3]) + ", " + Num(ctx.quad[k + 4]);
            }
            out += "]}";
        }
        if (m->GetDisplayAs() == DisplayAsType::Image || m->GetDisplayAs() == DisplayAsType::Label) {
            out += ",\n     \"draws\": " + Draws(m, is3d);
        }
        if (m->IsDMXModel() && !frames.empty()) {
            DrawJson(m, std::vector<unsigned char>(1 << 16, 0), is3d, 0);
        }
        if (m->GetDisplayAs() == DisplayAsType::Custom && !ctx.quad.empty()) {
            bkgQuads[m] = ctx.quad;
        }
        listed.push_back(m);
        tails.push_back(out.size());
    }

    // The frames, each as the house preview draws one: every model's nodes
    // set from it, then each model drawn in turn (a DMX model's draws), a
    // model with a motion parent moved by its parent's part.
    std::map<Model*, std::vector<std::string>> dmxFrames, motionFrames, movedFrames, bkgFrames, surfaceFrames;
    for (size_t f = 0; f < frames.size(); ++f) {
        for (Model* m : listed) {
            for (uint32_t n = 0; n < m->GetNodeCount(); ++n) {
                int32_t start = m->NodeStartChannel(n);
                unsigned char zero[4] = { 0, 0, 0, 0 };
                m->SetNodeChannelValues(n, start >= 0 && (size_t)start < frames[f].size() ? &frames[f][start] : zero);
            }
        }
        for (Model* m : listed) {
            if (m->IsDMXModel()) dmxFrames[m].push_back(DrawJson(m, frames[f], is3d, frameTimes[f]));
        }
        for (Model* m : listed) {
            if (m->GetMotionParent().empty()) continue;
            glm::mat4 motion(1.0f);
            const bool moved = m->GetMotionTransform(is3d, motion);
            std::string mj = "null";
            if (moved) {
                mj = "[";
                for (int c = 0; c < 4; ++c) {
                    for (int r = 0; r < 4; ++r) mj += (c == 0 && r == 0 ? "" : ", ") + Num(motion[c][r]);
                }
                mj += "]";
            }
            motionFrames[m].push_back(mj);
            // Where the house preview draws the model's lights and its
            // background on this frame: through the matrix its
            // DisplayModelOnWindow step applies (Model.cpp:3459,
            // CustomModel.cpp:182), the preview motion ahead of the
            // placement, z dropped in 2D.
            ModelScreenLocation& loc = m->GetModelScreenLocation();
            loc.PrepareToDraw(is3d, false);
            if (moved) loc.SetPreviewMotion(motion);
            else loc.ClearPreviewMotion();
            MatrixContext mc;
            mc.flat = !is3d;
            loc.ApplyModelViewMatrices(&mc);
            loc.ClearPreviewMotion();
            const bool lit = !m->IsDMXModel() && m->GetDisplayAs() != DisplayAsType::Image && m->GetDisplayAs() != DisplayAsType::Label;
            if (lit) {
                std::string lights = "[";
                bool firstLight = true;
                for (uint32_t n = 0; n < m->GetNodeCount(); ++n) {
                    for (const auto& co : m->GetNode(n)->Coords) {
                        const glm::vec3 w = mc.World(co.screenX, co.screenY, co.screenZ);
                        lights += std::string(firstLight ? "[" : ", [") + Num(w.x) + ", " + Num(w.y) + ", " + Num(w.z) + "]";
                        firstLight = false;
                    }
                }
                movedFrames[m].push_back(lights + "]");
            }
            auto q = bkgQuads.find(m);
            if (q != bkgQuads.end()) {
                std::string verts = "[";
                for (size_t k = 0; k + 4 < q->second.size(); k += 5) {
                    const glm::vec3 w = mc.World(q->second[k], q->second[k + 1], q->second[k + 2]);
                    verts += (k == 0 ? "" : ", ") + Num(w.x) + ", " + Num(w.y) + ", " + Num(w.z);
                }
                bkgFrames[m].push_back(verts + "]");
            }
            if (m->GetDisplayAs() == DisplayAsType::Image || m->GetDisplayAs() == DisplayAsType::Label) {
                surfaceFrames[m].push_back(Draws(m, is3d));
            }
        }
    }
    // Each model's entry: what the loop above wrote, then its frames.
    std::string models;
    size_t from = head;
    for (size_t i = 0; i < listed.size(); ++i) {
        Model* m = listed[i];
        models += out.substr(from, tails[i] - from);
        from = tails[i];
        const std::vector<std::string>& dmxDraws = dmxFrames[m];
        if (!dmxDraws.empty()) {
            models += ", \"draws\": [";
            for (size_t f = 0; f < dmxDraws.size(); ++f) models += (f == 0 ? "\n      " : ",\n      ") + dmxDraws[f];
            models += "]";
        }
        auto list = [&](const char* key, const std::vector<std::string>& v) {
            if (v.empty()) return;
            models += std::string(",\n     \"") + key + "\": [";
            for (size_t f = 0; f < v.size(); ++f) models += (f == 0 ? "\n      " : ",\n      ") + v[f];
            models += "]";
        };
        list("motion", motionFrames[m]);
        list("moved", movedFrames[m]);
        list("movedBackground", bkgFrames[m]);
        list("frameDraws", surfaceFrames[m]);
        models += "}";
    }
    out = out.substr(0, head) + models;
    out += "\n  ],\n  \"viewObjects\": [";
    ViewObjectManager vom(nullptr);
    vom.LoadViewObjects(root.child("view_objects"));
    fakegfx::FakePreview preview(1000, 1000, is3d);
    bool firstObject = true;
    for (const auto& [name, vo] : vom) {
        if (vo == nullptr) continue;
        // port of ModelPreview::ShouldDrawViewObject for the house preview
        // (ControllerObjectContext::None)
        bool drawn = is3d || !vo->GetIs3dOnly();
        if (const auto* co = dynamic_cast<const ControllerObject*>(vo)) {
            drawn = drawn && co->ShouldDrawIn(ControllerObjectContext::None) && om.GetController(co->GetControllerName()) != nullptr;
        }
        RecordingContext ctx;
        if (drawn) {
            std::unique_ptr<xlGraphicsProgram> solid(new xlGraphicsProgram(new fakegfx::RecCVA()));
            std::unique_ptr<xlGraphicsProgram> transparent(new xlGraphicsProgram(new fakegfx::RecCVA()));
            vo->Draw(&preview, &ctx, solid.get(), transparent.get(), false);
            ctx.program = "solid";
            solid->runSteps(&ctx);
            ctx.program = "transparent";
            transparent->runSteps(&ctx);
        }
        out += firstObject ? "\n" : ",\n";
        firstObject = false;
        out += "    {\"name\": " + Json(name) + ", \"displayAs\": " + Json(vo->GetDisplayAsString()) +
               ", \"active\": " + (vo->IsActive() ? "true" : "false") + ", \"drawn\": " + (drawn ? "true" : "false") +
               ",\n      \"solid\": " + DrawsJson(ctx.draws, "solid") + ",\n      \"transparent\": " + DrawsJson(ctx.draws, "transparent") + "}";
    }
    out += "\n  ],\n  \"notLoaded\": [";
    bool firstMissing = true;
    for (const auto& [name, type] : displayAs) {
        if (loaded.count(name) != 0 || type == "ModelGroup") continue;
        out += (firstMissing ? "" : ", ") + Json(name);
        firstMissing = false;
    }
    out += "]";
    if (!outsidePreview.empty()) {
        out += ",\n  \"outsidePreview\": [";
        for (size_t k = 0; k < outsidePreview.size(); ++k) out += (k == 0 ? "" : ", ") + Json(outsidePreview[k]);
        out += "]";
    }
    out += "\n}\n";
    fputs(out.c_str(), stdout);
    return 0;
}
